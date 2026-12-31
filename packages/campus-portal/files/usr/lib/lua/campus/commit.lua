-- 路由与 nft 由同一个写入器串行更新，验明摘除生效后再刷新硬件流表。
local U=require('campus.util')
local P=require('campus.process')
local R=require('campus.routes')
local F=require('campus.forwarding')
local Policy=require('campus.policy')
local Hnat=require('campus.hnat')
local M={}
local root='/var/run/campus-portal/'
local seqpath=root..'mark-sequence.json'
local runtime=root..'runtime-state.json'
local function phase(name,s)
    U.write(root..'commit.json',{phase=name,epoch=s.epoch,task=s.task,at=U.now()})
end
local function sequence(boot,old)
    local raw=U.read(seqpath,1048576) or U.read('/etc/campus-portal/mark-sequence.json',1048576)
    local seq=raw and assert(U.decode(raw),'generation_record_invalid') or {}
    if seq.boot~=boot then seq={boot=boot,counter=0,bindings={}} end
    assert(seq.counter>=0 and seq.counter<=255 and seq.counter%1==0,'generation_record_invalid')
    assert((old.used or 0)<=seq.counter,'generation_record_invalid')
    for _,m in pairs(old.members) do assert(m.mark_id<=seq.counter,'generation_record_invalid') end
    return seq
end
local function conntrack()
    for _,p in ipairs({'/usr/sbin/conntrack','/sbin/conntrack'}) do
        if require('nixio.fs').access(p) then return p end
    end
end
-- Without the userspace tool a read-only proc dump can prove that an
-- expired generation is empty. An unreadable dump is not evidence of expiry.
local function udp_empty(id)
    local f=io.open('/proc/net/nf_conntrack','r')
    if not f then return false end
    for line in f:lines() do
        if line:match('^ipv4%s+%d+%s+udp%s') then
            local mark=tonumber(line:match('%smark=(%d+)'))
            if not mark or math.floor(mark/16777216)==id then f:close();return false end
        end
    end
    f:close()
    return true
end
function M.drain(s,epoch,tool)
    for key,x in pairs(s.exits or {}) do
        assert(x.epoch<=epoch and key==tostring(x.mark_id),'cleanup_epoch_mismatch')
        for _,m in pairs(s.members) do assert(m.mark_id~=x.mark_id,'cleanup_mark_active') end
        if tool then
            local ok,r=P.ok({tool,'-D','-f','ipv4','-p','udp','--mark',U.mark(x.mark_id)..'/0xff000000'},'',5,nil,{out=524288})
            local empty=r.reason=='exited' and r.code==1 and (r.err or ''):match('%f[%d]0 flow entries have been deleted')
            if ok or empty then s.exits[key]=nil else s.cleanup_error='conntrack_cleanup_failed' end
        else
            s.udp_pin_fast_failover='degraded'
            if udp_empty(x.mark_id) then s.exits[key]=nil else s.cleanup_error='conntrack_cleanup_failed' end
        end
    end
    if not next(s.exits or {}) then s.cleanup_error=nil end
end
local function persist(s)
    U.write(F.path,s)
    if s.runtime then U.write(runtime,s.runtime) end
end
local function check(q)
    if not q then return end
    assert(U.now()<q.deadline and U.equal(U.load(root..'writer-ticket.json'),q),'task_expired')
end
local function publish(old,c,s,q)
    local before=F.read()
    F.owned(before,old)
    s.hnat_flush_on_failover=c.cfg.global.hnat_flush_on_failover
    s.topology={ingress=c.ingress,local4=c.local4,parent=c.cfg.global.parent,portal_hosts=c.portal_hosts,shadow_wans=c.shadow_wans}
    local script=F.render(c,s,before~=nil)
    assert(F.nft({'-c','-f','-'},script),'forwarding_compile_failed')
    s.kernel=F.compile(s,c)
    check(q)
    local now=F.read()
    assert((before~=nil)==(now~=nil),'forwarding_ownership_conflict')
    F.owned(now,old)
    -- 将 HNAT 清表意图随 pending 一并持久化，防止 nft 生效后崩溃漏清硬件流表。
    s.need_hnat_flush=old.need_hnat_flush or Hnat.should_flush(c.cfg.global,old.members,s.members) or nil
    old.pending=s
    U.write(F.path,old)
    assert(F.nft({'-f','-'},script),'forwarding_update_failed')
    phase('RulesApplied',s)
    F.owned(assert(F.read(),'forwarding_verify_failed'),s)
    phase('Verified',s)
    if s.need_hnat_flush then
        c.hnat_event=Hnat.flush(c.cfg.global,old.members,s.members,true) or c.hnat_event
        s.need_hnat_flush=nil
    else
        Hnat.restore_pending()
    end
    persist(s)
    M.drain(s,s.epoch,conntrack())
    persist(s)
    phase('Committed',s)
    return s
end
local function candidate(old,seq,q)
    return {epoch=(old.epoch or 0)+1,task=q,members={},controls={},used=seq.counter,
        exits=U.copy(old.exits or {}),runtime=old.runtime or U.load(runtime)}
end
local function entry(o,m)
    return {identity=F.binding(o),device=o.device,ip=o.ip,mark_id=m,ifindex=o.ifindex}
end
local function withdraw(old,c,seq,wanted,q,force)
    local s=candidate(old,seq,q)
    local changed=force or not old.kernel
    for name,m in pairs(old.members) do
        local o=c.outlets[name]
        if wanted[name] and o and o.valid and U.equal(m.identity,F.binding(o))
            and (not m.ifindex or m.ifindex==o.ifindex) then s.members[name]=m
        else
            changed=true
            local task=U.copy(q or {})
            task.slot=m.identity.slot;task.ifindex=m.ifindex or 0
            task.kind='cleanup'
            s.exits[tostring(m.mark_id)]={epoch=s.epoch,mark_id=m.mark_id,task=task}
        end
    end
    if not changed then return old end
    phase('Prepared',s)
    for _,o in ipairs(old.controls or {}) do
        local cur=c.outlets['cp_'..o.id]
        if cur and cur.valid and cur.device==o.device and cur.slot==o.slot and cur.ip==o.ip and cur.ifindex==o.ifindex then s.controls[#s.controls+1]=o end
    end
    c.controls=s.controls
    phase('RoutesReady',s)
    return publish(old,c,s,q)
end
local function sameLink(o,t)
    if not (o and o.valid and t and t.device==o.device and t.ip==o.ip and t.gateway==o.gateway
        and t.ifindex==o.ifindex and t.mask==o.mask and (not t.mac or t.mac==o.mac)) then return false end
    if not o.ssid then return true end
    -- 锁 BSSID 时以观测 BSSID 匹配为准（兼容隐藏热点无 ESSID）；未锁 BSSID 时必须观测到同名 SSID。
    if o.bssid~='' then return t.bssid==o.bssid and (not t.ssid or t.ssid=='' or t.ssid==o.ssid) end
    return t.ssid==o.ssid
end
local function update(req)
    local q=req.ticket
    check(q)
    local old=F.load()
    local doc=F.read()
    F.owned(doc,old)
    local c=F.context()
    local seq=sequence(c.boot_id,old)
    -- 若上次摘口提交在 nft 生效后中断，接纳 pending 后补刷一次 HNAT 并清除持久化意图。
    if old.need_hnat_flush then
        c.hnat_event=Hnat.flush(c.cfg.global,nil,nil,true) or c.hnat_event
        old.need_hnat_flush=nil
    else
        Hnat.restore_pending()
    end
    M.drain(old,old.epoch or 0,conntrack())
    persist(old)
    local wanted={}
    for name,t in pairs(req.links or {}) do
        if t.admit and sameLink(c.outlets[name],t) then wanted[name]=true end
    end
    local migrated=old.kernel and not old.kernel['chain:postrouting_guard']
    old=withdraw(old,c,seq,wanted,q,not doc or migrated or req.stop)
    if req.stop then return {members={},used=seq.counter,hnat_event=c.hnat_event} end
    local s=candidate(old,seq,q)
    phase('Prepared',s)
    local caps=require('campus.audit').capabilities()
    assert(not caps.offload_conflict,'offload_conflict')
    assert(caps.ready,'dependencies_missing')
    assert(U.wireless(c.cfg) or not caps.parents or caps.parents[c.cfg.global.parent],'unsafe_parent')
    F.foreign_marks()
    R.check_policy()
    local fw=assert(F.read('fw4'),'forwarding_fw4_read_failed')
    local failures={}
    local configured={}
    for slot,outlet in ipairs(c.cfg.outlets) do
        local name='cp_'..outlet.id
        local o=c.outlets[name]
        if o and o.valid then
            configured[slot]=true
            local id,err
            if wanted[name] then
                id,err=Policy.allocate(seq,o)
                if id and s.exits[tostring(id)] then id=nil;err='conntrack_cleanup_failed' end
                if err then failures[name]=err end
            end
            check(q)
            if id then U.write(seqpath,seq) end
            o.mark_id=id
            R.install(slot,o,q and q.deadline)
            s.controls[#s.controls+1]={slot=slot,id=o.id,device=o.device,ip=o.ip,ifindex=o.ifindex}
            if id then
                F.fw4(c,o,fw)
                s.members[name]=entry(o,id)
            end
        end
    end
    for slot=1,10 do if not configured[slot] then R.clear(slot) end end
    s.used=seq.counter
    phase('RoutesReady',s)
    c.controls=s.controls
    if not U.equal(old.members,s.members) or not U.equal(old.controls,s.controls) or req.refresh then
        local latest=F.context()
        assert(U.equal(latest.cfg,c.cfg),'forwarding_identity_changed')
        for name in pairs(s.members) do
            assert(sameLink(latest.outlets[name],c.outlets[name]),'forwarding_identity_changed')
        end
        old=publish(old,c,s,q)
    else
        phase('Verified',old)
        phase('Committed',old)
    end
    check(q)
    return {members=old.members,controls=old.controls,used=s.used,failures=failures,
        pin_slots=old.runtime.active_pin_slots,cleanup_error=old.cleanup_error,hnat_event=c.hnat_event}
end
function M.run(req) return F.locked(function() return update(req) end,45) end
function M.initialize() return M.run({refresh=true}) end
function M.cleanup()
    return F.locked(function()
        local old=F.load()
        local doc=F.read()
        F.owned(doc,old)
        R.cleanup()
        -- 配置已停用时不能再构造转发上下文。优先读取当前开关，读取失败沿用上次提交值。
        local setting=old.hnat_flush_on_failover or '1'
        pcall(function()
            local bus=assert(require('ubus').connect(nil,1))
            local ok,cfg=pcall(require('campus.config').load,bus)
            bus:close()
            if ok then setting=cfg.global.hnat_flush_on_failover end
        end)
        local s={epoch=(old.epoch or 0)+1,exits=old.exits or {},members={},used=old.used,
            hnat_flush_on_failover=setting,
            need_hnat_flush=(old.need_hnat_flush or (next(old.members)~=nil and setting=='1')) or nil}
        for _,m in pairs(old.members) do
            s.exits[tostring(m.mark_id)]={epoch=s.epoch,mark_id=m.mark_id}
        end
        old.pending=s
        U.write(F.path,old)
        if doc then assert(F.nft({'delete','table','inet','campus_portal'}),'forwarding_cleanup_failed') end
        assert(not F.read(),'forwarding_cleanup_failed')
        if s.need_hnat_flush then
            Hnat.flush({hnat_flush_on_failover=setting},old.members,s.members,true)
            s.need_hnat_flush=nil
        else
            Hnat.restore_pending()
        end
        persist(s)
        M.drain(s,s.epoch,conntrack())
        if s.cleanup_error then persist(s) else os.remove(F.path) end
        return true
    end)
end
return M
