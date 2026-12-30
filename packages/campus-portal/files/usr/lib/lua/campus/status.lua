-- 汇总出口、硬件策略和最近事件，不暴露无线与认证凭据。
local U=require('campus.util')
local J=require('campus.json')
local M={version='2.2.0-mt7981'}
-- 只公开无线观测值和剩余秒数，不透传出口配置中的密钥。
local function wifi_status(e,o,now)
    local w=e.wifi or {}
    local r=e.wifi_recovery or {}
    return {associated=w.associated or false,bssid=w.bssid or '',channel=w.channel or 0,
        signal=w.signal or J.null,ssid=w.ssid or '',locked=not not (o.bssid and o.bssid~='' and w.associated and w.bssid==o.bssid:lower() and not e.wifi_error),
        retry_in=math.max(0,(r.next_at or 0)-now)}
end
function M.event(events,id,code,category,level,control,detail)
    events[#events+1]={time=U.now(),ts=os.time(),outlet=id,code=code,category=category or 'system',
        level=level or 'info',control_outlet=control or J.null,detail=detail or ''}
    if #events>128 then table.remove(events,1) end
end
function M.snapshot(cfg,ctx)
    local now=U.now()
    local g=cfg.global
    local used=ctx.used or 0
    local status={version=M.version,enabled=g.enabled=='1',running=ctx.running or false,stale=false,
        started=ctx.started or 0,updated_at=ctx.started and now or 0,now_ts=os.time(),
        uptime=ctx.started and now-ctx.started or 0,memory_kb=ctx.started and
        (U.read('/proc/self/status',8192) or ''):match('VmRSS:%s*(%d+)') or '0',
        tcp_mode=g.tcp_mode,mode=g.mode or 'wired',hnat_flush_on_failover=g.hnat_flush_on_failover~='0',
        audit=ctx.audit or {state='pending',last_at=0,last_ts=0,drift=false,code='pending'},
        generation={used=used,max=255,exhausted=used>=255},events=ctx.events or {},
        outage=ctx.outage and ctx.outage:status() or {shared_outage=false,active=false,outage_seconds=0,
            rounds=0,reboot_enabled=g.auto_reboot=='1',reboot_used=false,cooldown_seconds=0,operators={}},
        outlets={},pins={}}
    local accounts,total,live={},0,{}
    local unavailable=status.audit.code=='forwarding_table_missing' or status.audit.code=='forwarding_ownership_conflict'
    for _,a in ipairs(cfg.accounts) do accounts[a.id]=a end
    for slot,o in ipairs(cfg.outlets) do
        local e=ctx.bySlot and ctx.bySlot[slot]
        if not unavailable and e and not e.withdrawing and e.member and (e.member.mark_id or 0)>0 and e.state.online then
            total=total+o.weight;live[slot]=o.id
        end
    end
    for slot,o in ipairs(cfg.outlets) do if o.enabled=='1' then
        local e=ctx.bySlot and ctx.bySlot[slot] or {}
        local s=e.state or {}
        local pending=s.state=='healthy' and not live[slot]
        local a=accounts[o.account] or {}
        local l=e.link or {}
        status.outlets[#status.outlets+1]={id=o.id,slot=slot,device=U.outlet_device(cfg,slot,o),account=o.account,
            account_label=a.label or '',operator=a.operator or '',category=o.category,
            state=pending and 'recovering' or s.state or 'down',maintenance=s.maintenance or '',online=s.online or false,
            forwarding_ready=live[slot]~=nil,authenticated=s.authenticated or false,code=pending and 'recovery_verifying' or s.code or 'stopped',
            ip=l.ip or '',actual_mac=l.mac or '',generation=e.member and e.member.mark_id or 0,
            weight_share=live[slot] and o.weight/total or 0,rx_mbps=e.rx or 0,tx_mbps=e.tx or 0,
            download_mbps=o.download_mbps,upload_mbps=o.upload_mbps,rtt_ms=s.rtt_ms or 0,
            probe_source=s.probe_source or '',wifi=U.wireless(cfg) and wifi_status(e,o,now) or nil,
            auth_paused=s.auth_paused or false,failures=s.failures or 0,retries=s.retries or 0,next_in=math.max(0,(s.next_at or 0)-now),
            last_check=s.last_check or 0,last_check_ts=s.last_check_ts or 0,last_recovery=s.last_recovery or 0,
            last_failure=s.last_failure or J.null,probes=s.probes or {}}
    end end
    for _,p in ipairs(cfg.pins) do
        local slot=ctx.pin_slots and ctx.pin_slots[p.id]
        local active=p.enabled=='1' and live[slot]
        status.pins[#status.pins+1]={id=p.id,name=p.name,enabled=p.enabled=='1',scope=p.scope,
            match_type=p.match_type,match_value=p.match_value,preferred_outlet=p.preferred_outlet,
            active_outlet=active or '',active_device=active and U.outlet_device(cfg,slot,cfg.outlets[slot]) or '',
            state=active and 'active' or p.enabled=='1' and 'unavailable' or 'disabled'}
    end
    return status
end
return M
