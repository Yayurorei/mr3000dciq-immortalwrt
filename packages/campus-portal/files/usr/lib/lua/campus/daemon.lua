-- 守护进程负责观察链路、分派探活和认证任务，双频恢复共用一个执行名额。
local n=require('nixio')
local U=require('campus.util')
local C=require('campus.config')
local P=require('campus.process')
local J=require('campus.json')
local Probe=require('campus.probe')
local State=require('campus.state')
local Status=require('campus.status')
local Outage=require('campus.outage')
local Wifi=require('campus.wifi')
local Recovery=require('campus.recovery')
local Hnat=require('campus.hnat')
local M={}
local root='/var/run/campus-portal/'
local function consume(file)
    local data=U.read(root..file,128)
    if data then os.remove(root..file);return data:match('^%s*(.-)%s*$') end
end
local function link(bus,e,initial,now)
    local dev=e.device
    local base='/sys/class/net/'..dev..'/'
    local v=bus:call('network.interface.'..e.name,'status',{}) or {}
    local ip,mask,gateway,address_error=U.link_address(v,dev)
    local raw_mac=(U.read(base..'address',64) or ''):match('^[%x:]+')
    local l={device=dev,ifindex=U.ifindex(dev),ip=ip,mask=mask,gateway=gateway,
        mac=raw_mac and raw_mac:lower() or nil}
    local carrier=(U.read(base..'carrier',8) or ''):match('^1')
    if e.wifi_recovery then
        l.carrier=carrier~=nil
        local hotplug=consume('wifi-'..e.name)
        if not e.link or e.link.ifindex~=l.ifindex then
            Wifi.reset(e)
            -- 仅接管旧规则时同步读首样，普通启动仍由异步监控采集。
            if initial and l.ifindex>0 then
                local _,code,w=Wifi.check({config=initial,outlet=e.outlet})
                if U.ifindex(dev)==l.ifindex then Wifi.record(e,now,code,w) end
            end
        elseif hotplug then Wifi.reset(e,true) end
        if e.wifi_error then l.reason=e.wifi_error
        elseif not e.wifi or not e.wifi.associated then l.reason='wait_link'
        else
            -- 使用 iwconfig 实际观测到的 ESSID/BSSID，绝不把配置值当观测值。
            l.ssid=e.wifi.ssid
            l.bssid=e.wifi.bssid
        end
    end
    -- 有线严格核对配置 MAC；无线默认跟随射频真实单播 MAC，仅在显式配置非空 mac 时比对。
    local configured_mac=e.outlet.mac or ''
    local mac_ok=U.mac(l.mac) and ((e.wifi_recovery and configured_mac=='') or l.mac==configured_mac)
    if l.ifindex==0 or not carrier then l.reason='wait_link'
    elseif not mac_ok then l.reason='duplicate_upstream_identity'
    elseif l.reason then return l
    elseif address_error then l.reason=address_error
    else l.valid=true end
    return l
end
local function sample(e,now,hw)
    local prev=e.sample
    local idx=e.link and e.link.ifindex
    e.sample={at=now,idx=idx}
    for _,dir in ipairs({'rx','tx'}) do
        local bytes=tonumber(U.read('/sys/class/net/'..e.device..'/statistics/'..dir..'_bytes',48))
        e.sample[dir]=bytes
        local sw=0
        if prev and prev.idx==idx and prev[dir] and bytes and now>prev.at then
            sw=math.max(0,bytes-prev[dir])*8e-6/(now-prev.at)
        end
        -- 软硬件计数可能重叠，收发分别取较大值，避免重复计入。
        e[dir]=math.max(sw,hw and hw[dir] or 0)
    end
end
function M.sample_traffic(ctx,now)
    -- 所有出口共用一次硬件流表采样，硬件基线保存在守护进程上下文中。
    local ip_map={}
    for _,e in ipairs(ctx.entries) do
        local l=e.link
        if l and (l.ifindex or 0)>0 and U.ip(l.ip) and l.ip~='0.0.0.0' then
            ip_map[l.ip]=e
        end
    end
    local rates
    rates,ctx.hnat_sample=Hnat.sample_traffic(ctx.hnat_sample,ip_map,now)
    for _,e in ipairs(ctx.entries) do
        sample(e,now,e.link and ip_map[e.link.ip]==e and rates[e])
    end
end
local function spawn(q,timeout)
    return P.spawn({'/usr/bin/lua','/usr/libexec/campus-portal-worker'},J.encode(q),timeout,
        {CAMPUS_WORKER='1'},{input=65536,out=65536})
end

-- An anomaly has its own peer window. A simultaneous successful control is
-- evidence only while its link identity and the original ticket still match.
function M.probe(ctx,e,now)
    local s=e.state
    local confirm=s.confirm
    -- 无线确认可能先后等待同运营商和其他运营商两轮对照。
    local window=U.wireless(ctx.g) and (2*ctx.g.ping_timeout+1) or 2.2
    local ticket=State.ticket(s,'probe',now+window)
    e.probing=ticket
    local answer,peer,peerTicket,complete
    local routeReady=not confirm
    local routeOK=true
    local function finish(at)
        if not answer or (not answer.success and (not complete or not routeReady)) then return end
        if e.probing~=ticket then return end
        e.probing=nil
        if not State.valid(s,ticket,at) then return end
        if peer and (not State.valid(peer.state,peerTicket,at) or not peer.member or not peer.state.online) then peer=nil end
        -- 已提交的成员仍继续探活，复核期间不能用旧探测回执重新准入。
        if e.wifi_pending and not s.online and answer.success then
            s.portal_unreachable_streak=0;s.recover_hits=0;return
        end
        local before=s.online
        if not answer.success and answer.code~='local_probe_error' and not routeOK then
            s.online=false;s.state='down';s.code='route_isolation_failed';s.next_at=at+ctx.g.interval
            e.control=false;s.confirm=nil;s.recover_hits=0;s.soft_failures=0;ctx.nextAudit=at;ctx.dirty=true
        else State.probe(s,answer,at,ctx.g,confirm,peer) end
        if before~=s.online then
            ctx.dirty=true
            ctx.event(s.id,s.code,'switch',s.online and 'info' or 'warn',peer and peer.outlet.id)
        elseif answer.code=='local_probe_error' then ctx.event(s.id,answer.code,'system','warn') end
        if s.online and answer.success and ctx.cfg then
            -- Restore stagger after concurrent portal replies without pushing
            -- the next health check later than the configured interval.
            local period=ctx.g.interval
            local phase=(e.slot-1)*period/#ctx.cfg.outlets
            local delay=(phase-at)%period
            if delay>=period/2 then s.next_at=at+delay end
        end
        if s.detected and confirm then ctx.outage:complete(s.id) end
        if s.online and e.stamp and not e.recorded then U.write(e.authpath,e.stamp);e.recorded=true end
    end
    local function controls(same)
        local pending=0
        for _,other in ipairs(ctx.entries) do
            if other~=e and other.control and other.link.valid and other.member
                and (other.account.operator==e.account.operator)==same then
                local candidate=other
                pending=pending+1
                local t=State.ticket(candidate.state,'peer_'..s.id,ticket.deadline)
                Probe.start(ctx.pool,candidate.link.ip,ctx.g,true,function(r,at)
                    if e.probing~=ticket or complete then return end
                    pending=pending-1
                    if r.success and State.valid(candidate.state,t,at) and candidate.member then
                        candidate.state.portal_unreachable_streak=0
                        peer=candidate;peerTicket=t;complete=true
                    elseif pending==0 then
                        if same then controls(false) else complete=true end
                    end
                    finish(at)
                end)
            end
        end
        if pending==0 then
            if same then controls(false) else complete=true end
        end
    end
    if confirm then
        controls(true)
        local l=e.link
        local ok,job=pcall(P.spawn,{'/sbin/ip','-4','route','get',ctx.g.ping_host,'from',l.ip},'',1)
        if not ok then
            e.probing=nil
            State.probe(s,{code='local_probe_error'},now,ctx.g)
            return
        end
        ctx.routes[job]=function(r,at)
            routeReady=true
            routeOK=r.reason=='exited' and r.code==0 and (r.out..' '):find(' dev '..l.device..' ',1,true)
                and (r.out..' '):find(' table '..(20000+e.slot)..' ',1,true)
            finish(at)
        end
    else complete=true end
    Probe.start(ctx.pool,e.link.ip,ctx.g,confirm,function(r,at)
        answer=r;finish(at)
    end)
end

local function waiting_dhcp(e)
    return e.wifi_recovery and e.wifi and e.wifi.associated and e.link.reason=='wait_address'
end

-- 以锁释放为起点延后主动断开，健康出口仍能验证和转发。
local function reloadState(ctx,now,busy)
    if ctx.reloading and not busy then
        for _,e in ipairs(ctx.entries) do
            if e.wifi_recovery then
                -- 额外五秒只约束断开重连，不额外推迟 DHCP 续租。
                e.dhcp_settle_until=e.dhcp_settle_until or e.settle_until or 0
                e.settle_until=math.max(e.settle_until or 0,now+5)
                e.wifi_next=0
            end
        end
    end
    ctx.reloading=busy
end
local function observe(ctx,bus,now,forced,initial)
    if ctx.g and U.wireless(ctx.g) then reloadState(ctx,now,Wifi.reloading()) end
    local seen,seenMac={},{}
    for _,e in ipairs(ctx.entries) do
        local l=link(bus,e,initial and ctx.g,now)
        local prev=e.link
        e.link=l
        if e.wifi_recovery then
            -- 首次启动、STA 重建和新关联都要给驱动及 DHCP 留出稳定时间。
            if not prev or prev.ifindex~=l.ifindex or (l.carrier and not prev.carrier)
                or (l.bssid and l.bssid~=prev.bssid) then
                e.settle_until=now+10;e.dhcp_settle_until=e.settle_until
                e.dhcp_retries=0
            end
            if not waiting_dhcp(e) then e.dhcp_retries=0 end
            if l.valid then e.dhcp_reconnect_at=nil end
        end
        if l.valid then
            if seen[l.ip] then
                local prev=seen[l.ip]
                prev.valid=nil;prev.reason='duplicate_upstream_identity'
                l.valid=nil;l.reason=prev.reason
            end
            seen[l.ip]=l
            -- 无线模式跟随射频硬件 MAC 时，必须确保多路出口实际硬件 MAC 互不重复。
            if seenMac[l.mac] then
                local prev=seenMac[l.mac]
                prev.valid=nil;prev.reason='duplicate_upstream_identity'
                l.valid=nil;l.reason=prev.reason
            end
            seenMac[l.mac]=l
        end
    end
    for _,e in ipairs(ctx.entries) do
        local s=e.state
        local changed=State.observe(s,e.link,now)
        if changed or forced=='all' or forced==s.id then
            if not changed then
                s.link_identity_ver=s.link_identity_ver+1;s.tasks={}
                s.online=false;s.authenticated=false;s.state='recovering'
            end
            -- 关闭 STA 本身也会触发掉线通知，不能在写回 Enable=1 前杀掉恢复任务。
            if e.job and e.task~='wifi_recover' then P.cancel(e.job) end
            e.control=false;e.probing=nil;e.recorded=false;e.member=nil
            if e.wifi_recovery and not e.link.valid then ctx.collectUntil=nil end
            if forced=='all' or forced==s.id then
                State.force(s)
                if e.pausepath then os.remove(e.pausepath) end
            end
            s.need_status=e.link.valid and not s.auth_paused and not s.force;s.need_login=nil
            s.next_at=now+(e.slot-1)*.08
            s.retry_at=now+(e.link.valid and 0 or 10)
            ctx.super.link_identity_ver=ctx.super.link_identity_ver+1
            ctx.dirty=true
            ctx.event(s.id,s.code,'switch')
        end
    end
    if ctx.writer and not State.valid(ctx.super,ctx.writer.ticket,now) then
        os.remove(root..'writer-ticket.json')
    end
end
local function startGlobal(ctx,task,now)
    local duration=task=='commit' and 45 or 30
    local ticket=State.ticket(ctx.super,task,math.ceil(now+duration))
    local q={task=task,ticket=ticket}
    if task=='commit' then
        q.links={};q.refresh=ctx.refresh
        for _,e in ipairs(ctx.entries) do
            local l=U.copy(e.link)
            l.admit=e.state.online and not ctx.blocked;l.link_identity_ver=e.state.link_identity_ver
            -- Withdrawal can commit before the rest of the worker succeeds.
            if not l.admit then e.withdrawing=true end
            q.links[e.name]=l
        end
        U.write(root..'writer-ticket.json',ticket)
        ctx.dirty=false;ctx.refresh=false
    else ctx.nextAudit=now+90 end
    return {ticket=ticket,job=spawn(q,duration),request=q}
end
-- 摘除可能早于最终提交，过期回执只记录已发生的硬件操作。
local function commitEvents(ctx,r)
    if type(r)~='table' then return end
    if type(r.hnat_event)=='string' then
        ctx.event('service',r.hnat_event,'system',r.hnat_event=='hnat_flush_failed' and 'warn' or 'info')
    end
    if r.cleanup_error then ctx.event('service',r.cleanup_error,'system','error') end
end
local function globalResult(ctx,task,now)
    local item=ctx[task]
    if not item then return end
    local result=P.poll(item.job)
    if not result then return end
    ctx[task]=nil
    local r=result.code==0 and result.reason=='exited' and U.decode(result.out)
    if task=='writer' and r and U.equal(r.ticket,item.ticket) then commitEvents(ctx,r) end
    if not State.valid(ctx.super,item.ticket,now) or not r or not U.equal(r.ticket,item.ticket) then
        r={error=true,code='task_expired'}
    end
    if task=='reader' then
        ctx.audit={state=r.error and 'error' or 'ok',drift=r.error or false,code=r.code,last_at=now,last_ts=os.time()}
        if r.error then
            if r.code=='offload_conflict' or r.code=='forwarding_mark_conflict' or r.code=='route_mark_conflict' or r.code=='route_policy_conflict' then
                ctx.blocked=true;ctx.dirty=true
            end
            ctx.event('service',r.code,'audit','warn')
            if r.code=='forwarding_table_missing' or r.code=='route_isolation_failed' or r.code=='topology_changed' or r.code=='transaction_pending' then
                ctx.dirty=true;ctx.refresh=r.code=='topology_changed' or ctx.refresh
            end
        elseif ctx.blocked then ctx.blocked=false;ctx.dirty=true end
        return
    end
    if r.error then
        ctx.dirty=true;ctx.refresh=ctx.refresh or item.request.refresh
        ctx.retry=now+(r.code=='task_expired' and .1 or 5)
        if r.code~='task_expired' then ctx.audit={state='error',drift=true,code=r.code,last_at=now,last_ts=os.time()} end
        ctx.event('service',r.code,'system','error')
        return
    end
    if ctx.audit and ctx.audit.drift then ctx.nextAudit=now end
    if item.request.refresh then ctx.collectUntil=now+1.2 end
    if r.used>=230 and (not ctx.used or ctx.used<230) then ctx.event('service','generation_budget_low','system','warn') end
    ctx.pin_slots=r.pin_slots;ctx.used=r.used
    if r.cleanup_error or r.hnat_event=='hnat_flush_failed' then
        ctx.cleanupAfter=now+10
    else ctx.cleanupAfter=nil end
    local allowed={}
    for _,o in ipairs(r.controls) do allowed[o.slot]=o end
    for _,e in ipairs(ctx.entries) do
        local m=r.members[e.name]
        e.member=m
        e.withdrawing=nil
        local ctrl=allowed[e.slot]
        e.control=e.link.valid and ctrl and ctrl.ip==e.link.ip and ctrl.ifindex==e.link.ifindex
        local failure=r.failures[e.name]
        if failure then
            -- 本轮末尾才释放的路由，下轮才能分配。沿用清理定时器，避免反复报同一个错。
            if failure=='generation_exhausted' then ctx.cleanupAfter=now+10 end
            if e.state.maintenance~=failure then ctx.event(e.outlet.id,failure,'system','error') end
            e.state.maintenance=failure
        end
        if m and (e.state.maintenance=='conntrack_cleanup_failed' or e.state.maintenance=='generation_exhausted') then
            e.state.maintenance=''
        end
    end
    -- 双拨首次入池即安排只读核验，避免重启接管必须等满首个巡检周期。
    if not ctx.audit and U.wireless(ctx.g) and next(r.members) then ctx.nextAudit=now end
end
local function recoveryResult(ctx,e,data,now)
    -- 恢复过程中地址和链路版本会变化。只结算本次退避，重新观测后才允许入网。
    if not data or not U.equal(data.ticket,e.ticket) then data={code='worker_timeout'} end
    if data.wifi_attempted~=false then
        Recovery.attempt(e.wifi_recovery,now)
        -- 第一次缺地址仍快速重连。再次拆同一 STA 前留足 AC 老化时间，期间照常续租。
        if e.recovering_dhcp then
            e.dhcp_reconnect_at=now+300
            e.dhcp_retries=0
        end
        e.settle_until=now+10;e.dhcp_settle_until=e.settle_until
    end
    e.recovering_dhcp=nil
    if data.code=='wireless_reloading' then reloadState(ctx,now,true) end
    Wifi.reset(e)
    ctx.observeSoon=true
    local ok=data.code=='wifi_recovery' or data.code=='link_recovered'
    local detail=data.recovery_stage or ''
    if data.release then detail=detail..' '..data.release end
    ctx.event(e.state.id,data.code,'system',ok and 'info' or 'warn',nil,detail)
end
-- 错密只在被拒时写一次，设备重启仍暂停。文件仅保存配置指纹，不保存账号和密码。
local function pauseKey()
    local ok,r=P.ok({'/usr/bin/sha256sum','/etc/config/campus_portal'},'',2)
    return ok and r.out:match('^%x+') or nil
end
local function savePause(e)
    U.mkdir('/etc/campus-portal')
    U.write(e.pausepath,assert(e.config_key))
end
local function workers(ctx,now)
    local statusCount,heavy=0,0
    local repairing=false
    for _,e in ipairs(ctx.entries) do
        local s=e.state
        if e.job then
            local r=P.poll(e.job)
            if r then
                local data=r.reason=='exited' and r.code==0 and U.decode(r.out)
                -- 整个认证进程超时也走同一套状态机，过期或换链路回执仍由票据拦截。
                if r.reason=='timeout' and (e.task=='status' or e.task=='login') then
                    local status=e.task=='status'
                    data={ticket=e.ticket,kind=status and 'unknown' or 'temporary',
                        code=status and 'portal_status_timeout' or 'portal_login_timeout'}
                end
                e.job=nil
                if e.task=='wifi_recover' then
                    recoveryResult(ctx,e,data,now)
                elseif State.valid(s,e.ticket,now) and data and U.equal(data.ticket,e.ticket) then
                    local wasOnline=s.online
                    if data.wifi_error then
                        -- 认证前复核也会超时。沿用监控的宽限，明确漫游才立即撤销控制权。
                        if data.wifi_error=='wireless_reloading' then reloadState(ctx,now,true) end
                        Wifi.record(e,now,data.wifi_error,data.wifi)
                        if e.wifi_error then
                            e.control=false;e.probing=nil;s.online=false;ctx.observeSoon=true
                        else
                            s.need_status=true;s.retry_at=now+2
                        end
                    elseif e.task=='status' then
                        local event=State.portal(s,data,now,ctx.g)
                        if event then ctx.event(s.id,event,'auth','warn') end
                    elseif e.task=='login' then
                        State.login(s,data,now,ctx.g)
                        if s.auth_paused and e.pausepath and not pcall(savePause,e) then
                            ctx.event(s.id,'auth_pause_write_failed','system','warn')
                        end
                    else
                        -- 在同一关联下累计地址或默认路由未就绪的续租次数。
                        if waiting_dhcp(e) and (data.code=='dhcp_recovery' or data.code=='dhcp_recovery_failed') then
                            e.dhcp_retries=(e.dhcp_retries or 0)+1
                        end
                        s.retry_at=now+30
                    end
                    if wasOnline~=s.online then ctx.dirty=true end
                    ctx.event(s.id,data.code,'auth',(data.error or data.wifi_error) and 'warn' or 'info')
                elseif e.link.valid and not s.auth_paused then s.need_status=true;s.retry_at=now+ctx.g.retry_initial end
            elseif e.task=='wifi_recover' then repairing=true
            elseif e.task=='status' then statusCount=statusCount+1 else heavy=heavy+1 end
        end
    end
    for _,e in ipairs(ctx.entries) do
        local s=e.state
        if e.wifi_recovery then
            Recovery.health(e.wifi_recovery,s.online and s.state=='healthy' and s.reachable,now)
        end
        local trusted=not e.wifi_recovery or (not ctx.reloading and not e.wifi_pending and not e.wifi_error
            and e.wifi and e.wifi.associated and e.link.valid)
        local cooling=State.cooling(s,now)
        if e.control and not s.auth_paused and not e.probing and (trusted or s.online)
            and not (e.job and e.task=='wifi_recover') and now>=s.next_at then M.probe(ctx,e,now) end
        -- 无对照时两路可能仍是 suspect 成员。连续门户不可达后先正常摘口，等提交完成再串行重连。
        local blackhole=e.wifi_recovery and trusted and not s.auth_paused and not s.force
            and s.state~='healthy' and s.portal_unreachable_streak>=3
            and now>=(e.settle_until or 0) and Recovery.ready(e.wifi_recovery,now)
        if not e.job and (blackhole or now>=s.retry_at) then
            local task,timeout
            local settled=now>=(e.settle_until or 0)
            local stuck=waiting_dhcp(e) and (e.dhcp_retries or 0)>=3
            local renewing=stuck and now<(e.dhcp_reconnect_at or 0)
            local shared=ctx.outage.shared_outage or ctx.outage.operators[e.account.operator].outage
            -- 排队等待重连时保留公网探测，不抢发降级登录。
            local authReady=trusted and e.control and not s.auth_paused and not blackhole
            local reason=e.link.reason
            local repairLink=reason=='wait_link' or reason=='bssid_mismatch' or reason=='ssid_mismatch'
                or reason=='ssid_status_unavailable' or reason=='bssid_status_unavailable'
            -- 两路恢复共用一个执行名额，扫描和退避均不阻塞另一路的探活、认证。
            if e.wifi_recovery and not ctx.reloading and not e.wifi_pending and settled and (e.wifi or e.wifi_error)
                and not repairing and not e.wifi_job and not ctx.writer and not ctx.dirty
                and (blackhole or not e.member) and e.link.ifindex>0 and Recovery.ready(e.wifi_recovery,now)
                and (blackhole or (stuck and not renewing) or repairLink) then
                if Wifi.reloading() then
                    -- 轮询周期只有 40ms，持锁期间不必每轮都打开锁文件。
                    reloadState(ctx,now,true);s.retry_at=now+1
                elseif blackhole and (s.online or e.member) then
                    s.online=false;s.state='down';s.code='outlet_transport_failed'
                    ctx.dirty=true
                    ctx.event(s.id,s.code,'switch','warn')
                else
                    task='wifi_recover';timeout=55;repairing=true
                    e.recovering_dhcp=stuck
                    if blackhole then
                        -- 不让断链前发出的探活回执把正在重连的出口加回转发池。
                        e.probing=nil;s.tasks.probe=nil;s.recover_hits=0;s.confirm=nil
                        s.portal_unreachable_streak=0;s.fallback_login=nil;s.need_status=true
                        ctx.event(s.id,'wifi_blackhole_recovery','system','warn')
                    end
                end
            elseif authReady and not ctx.blocked and not cooling and not s.online
                and (s.force or s.need_login or s.fallback_login) and not e.member and not ctx.writer and heavy<1
                and now>=ctx.loginAfter and (not shared or s.force or s.fallback_login or not s.ever_online
                    or s.code=='portal_uid_mismatch' or (s.offline or 0)>=3) then
                if s.fallback_login then
                    s.fallback_login=nil;s.fallback_used=true
                    ctx.event(s.id,'portal_status_fallback','auth','warn')
                end
                task='login';timeout=ctx.g.status_timeout+ctx.g.auth_timeout+3
                ctx.loginAfter=now+(shared and 30 or 3)
            elseif authReady and s.need_status and statusCount<3 and not s.force and not s.fallback_login then
                task='status';timeout=ctx.g.status_timeout+1;s.need_status=nil
            -- 设备绑定错误交给 netifd 复核，不计入断开 STA 的升级次数。
            elseif not shared and now>=(e.dhcp_settle_until or e.settle_until or 0) and (not stuck or renewing)
                and (e.link.reason=='wait_address' or e.link.reason=='device_mismatch') and heavy<1 and not ctx.writer then
                if e.wifi_recovery and (ctx.reloading or Wifi.reloading()) then reloadState(ctx,now,true);s.retry_at=now+1
                else task='recover';timeout=5;s.retry_at=now+30 end
            end
            if task then
                if e.wifi_recovery and task=='login' then timeout=timeout+6
                elseif e.wifi_recovery and task=='status' then timeout=timeout+2 end
                local t=State.ticket(s,task,math.ceil(now+timeout))
                e.ticket=t;e.task=task
                -- 查询只传用户名，完整凭据仅交给登录任务。
                local account=task=='login' and e.account or task=='status' and {username=e.account.username} or nil
                e.job=spawn({ticket=t,task=task,interface=e.name,link=e.link,outlet=e.outlet,
                    config=ctx.g,dhcp_stuck=stuck,blackhole=blackhole,account=account},timeout)
                if task=='status' then statusCount=statusCount+1
                elseif task~='wifi_recover' then heavy=heavy+1 end
            end
        end
    end
end
-- 只有旧快照、当前关联、认证凭据和内核规则同时可信时才接管。
function M.resume(ctx,prior,now)
    if not prior or prior.running~=true or not prior.audit or prior.audit.state~='ok'
        or prior.audit.drift or type(prior.updated_at)~='number' or now<prior.updated_at
        or now-prior.updated_at>12 or type(prior.outlets)~='table'
        or #ctx.entries==0 or #prior.outlets~=#ctx.entries then return end
    for i,e in ipairs(ctx.entries) do
        local o=prior.outlets[i]
        if type(o)~='table' or not e.link.valid or e.state.force or e.state.auth_paused or not e.stamp
            or U.read(e.authpath,64)~=e.stamp or o.id~=e.outlet.id or o.slot~=e.slot
            or o.ip~=e.link.ip or o.actual_mac~=e.link.mac or not o.forwarding_ready
            or not o.authenticated or o.state~='healthy' then return end
        if e.wifi_recovery and (not e.wifi or not e.wifi.associated or e.wifi_error or e.wifi_pending
            or not o.wifi or not o.wifi.associated or o.wifi.bssid~=e.wifi.bssid or o.device~=e.device
            or type(o.generation)~='number' or o.generation<1 or o.generation>255) then return end
    end
    if not P.ok({'/usr/libexec/campus-portal-forwarding','verify'},'',5) then return end
    for i,e in ipairs(ctx.entries) do
        e.control=true
        local s=e.state
        s.authenticated=true
        if e.wifi_recovery then
            -- 仍在转发的旧成员无需再次入池，首轮提交不能因无线探测尚未结束摘口。
            e.member={mark_id=prior.outlets[i].generation}
            s.online=true;s.ever_online=true;s.reachable=true;s.state='healthy';s.code='online'
            s.need_status=nil;e.recorded=true
            ctx.audit=prior.audit
        end
    end
    if ctx.g and U.wireless(ctx.g) then
        ctx.used=prior.generation and prior.generation.used
        ctx.pin_slots={}
        for _,pin in ipairs(prior.pins or {}) do
            for _,e in ipairs(ctx.entries) do
                if pin.active_outlet==e.outlet.id then ctx.pin_slots[pin.id]=e.slot end
            end
        end
    end
    ctx.collectUntil=U.now()+2.2
    ctx.nextAudit=ctx.collectUntil
    return true
end
-- 仅热重启且配置相同（允许调整容量）时交接。停用、切模式、换凭据仍走撤销流程。
local function handover(ctx,bus)
    if not U.wireless(ctx.g) or U.read(root..'stop',16)~='restart' or ctx.writer or ctx.dirty
        or not ctx.audit or ctx.audit.state~='ok' or ctx.audit.drift then return false end
    for _,e in ipairs(ctx.entries) do
        if not e.member or not e.state.online or e.state.state~='healthy' or not e.state.authenticated
            or e.wifi_pending or e.wifi_error or e.withdrawing then return false end
    end
    local cfg=C.load(bus)
    cfg=C.validate(cfg,cfg,true)
    for i,o in ipairs(cfg.outlets) do
        local old=ctx.cfg.outlets[i]
        if not old then return false end
        o.download_mbps=old.download_mbps;o.upload_mbps=old.upload_mbps
    end
    return U.equal(cfg,ctx.cfg)
end
function M.run()
    U.mkdir(root)
    local lock=assert(n.open(root..'daemon.lock','a','600'))
    if not lock:lock('tlock') then lock:close();return end
    local bus=assert(require('ubus').connect(nil,1))
    local cfg=C.load(bus)
    if cfg.global.enabled~='1' then bus:close();lock:close();return end
    cfg=C.validate(cfg,cfg,true)
    local version=U.token()
    local ctx={entries={},bySlot={},events={},pool={},routes={},running=true,started=U.now(),super=State.new('service',0,version),
        cfg=cfg,g=cfg.global,dirty=true,refresh=true,nextAudit=U.now()+60,retry=0,loginAfter=0}
    local wireless=U.wireless(cfg)
    ctx.event=function(...) Status.event(ctx.events,...) end
    ctx.outage=Outage.new({auto_reboot=ctx.g.auto_reboot,event=function(code)ctx.event('service',code)end,
        reboot=function()
            if os.getenv('CAMPUS_TEST') or not U.equal(C.load(bus),cfg) then return false end
            return P.ok({'/sbin/reboot'},'',5)
        end})
    -- 捕获本次加载的版本，避免旧登录的迟到拒绝把刚保存的新配置也暂停。
    local config_key=pauseKey()
    local accounts={}
    for _,a in ipairs(cfg.accounts) do accounts[a.id]=a end
    for slot,o in ipairs(cfg.outlets) do if o.enabled=='1' then
        local a=accounts[o.account]
        local e={outlet=o,account=a,name='cp_'..o.id,slot=slot,state=State.new(o.id,slot,version),authpath=root..'auth-'..o.id}
        e.device=U.outlet_device(cfg,slot,o)
        if wireless then e.wifi_recovery={};e.settle_until=ctx.started+10 end
        local ok,r=P.ok({'/usr/bin/sha256sum'},J.encode({a.username,a.password,a.operator,o.category,o.mac}),2)
        e.stamp=ok and r.out:match('^%x+')
        local prev=U.read(e.authpath,64)
        e.pausepath='/etc/campus-portal/auth-paused-'..o.id
        local paused=U.read(e.pausepath,64)
        e.config_key=config_key
        if paused and (not config_key or paused==config_key) then e.state.auth_paused=true
        else
            if paused then os.remove(e.pausepath) end
            e.state.force=prev and e.stamp and prev~=e.stamp
        end
        ctx.bySlot[slot]=e;ctx.entries[#ctx.entries+1]=e
    end end
    local nextObserve,nextSample,nextWrite=0,0,0
    local previous=U.load(root..'status.json')
    local ok,err=pcall(function()
        while not U.read(root..'stop',16) do
            local now=U.now()
            local forced=consume('relogin')
            local network=consume('event') or consume('firewall')
            if network then ctx.nextAudit=now end
            if wireless then
                for _,e in ipairs(ctx.entries) do
                    if e.link and Wifi.monitor(e,now,ctx.reloading) then ctx.observeSoon=true end
                end
            end
            if forced or network or ctx.observeSoon or now>=nextObserve then
                ctx.observeSoon=nil
                local takeover=wireless and previous and previous.running and not forced
                observe(ctx,bus,now,forced,takeover)
                if takeover then now=U.now() end
                nextObserve=now+1
                if previous then
                    if not forced and M.resume(ctx,previous,now) then
                        ctx.event('service','control_routes_verified','system','info')
                        now=U.now()
                    end
                    previous=nil
                end
            end
            if now>=nextSample then
                M.sample_traffic(ctx,now)
                nextSample=now+3
            end
            for job,callback in pairs(ctx.routes) do
                local r=P.poll(job)
                if r then ctx.routes[job]=nil;callback(r,now) end
            end
            globalResult(ctx,'writer',now)
            globalResult(ctx,'reader',now)
            if ctx.cleanupAfter and now>=ctx.cleanupAfter then ctx.dirty=true;ctx.cleanupAfter=nil end
            if ctx.dirty and not ctx.writer and now>=ctx.retry and now>=(ctx.collectUntil or 0) then ctx.writer=startGlobal(ctx,'commit',now)
            elseif not ctx.writer and not ctx.reader and now>=ctx.nextAudit then ctx.reader=startGlobal(ctx,'audit',now) end
            ctx.outage:arbitrate(ctx.entries,{enabled=true,configured=#ctx.entries>0,wireless=wireless,
                isolated=os.getenv('CAMPUS_TEST')~=nil,pending=ctx.writer~=nil,
                carrier=not wireless and (U.read('/sys/class/net/'..ctx.g.parent..'/carrier',16) or ''):match('^1')~=nil})
            workers(ctx,now)
            if now>=nextWrite then U.write(root..'status.json',Status.snapshot(cfg,ctx));nextWrite=now+1 end
            Probe.poll(ctx.pool,40)
        end
    end)
    os.remove(root..'writer-ticket.json')
    local jobs={}
    for job in pairs(ctx.routes) do jobs[#jobs+1]=job end
    local interrupted
    for _,e in ipairs(ctx.entries) do
        if e.wifi_job then jobs[#jobs+1]=e.wifi_job end
        if e.job then
            jobs[#jobs+1]=e.job
            if e.task=='wifi_recover' then interrupted=e end
        end
    end
    for _,key in ipairs({'reader','writer'}) do if ctx[key] then jobs[#jobs+1]=ctx[key].job end end
    for _,job in ipairs(jobs) do P.cancel(job) end
    for _,job in ipairs(jobs) do while not P.poll(job) do n.nanosleep(0,10000000) end end
    -- 停用可能打断 Enable=0 与 Enable=1 之间的写入，仅恢复原接口。
    if interrupted and U.ifindex(interrupted.device)==interrupted.ticket.ifindex then
        local called,up=pcall(P.ok,{'/usr/sbin/iwpriv',interrupted.device,'set','ApCliEnable=1'},'',5)
        if not called or not up then ctx.event(interrupted.outlet.id,'wifi_recovery_failed','system','warn') end
    end
    local checked,keep=pcall(handover,ctx,bus)
    if not (ok and checked and keep) then
        local stopped,result=pcall(require('campus.commit').run,{stop=true})
        if stopped then commitEvents(ctx,result) end
        if not ok or not stopped then ctx.event('service','daemon_error','system','error') end
        ctx.running=false;ctx.bySlot={}
    end
    U.write(root..'status.json',Status.snapshot(cfg,ctx))
    os.remove(root..'stop')
    bus:close();lock:close()
    if not ok then error(err) end
end
M.link=link
M.observe=observe
M.workers=workers
return M
