-- 只读核对内核规则和出口设备，避免在审计过程中触发写入或恢复。
local U=require('campus.util')
local F=require('campus.forwarding')
local R=require('campus.routes')
local M={}
function M.capabilities()
    local bus=assert(require('ubus').connect(nil,1))
    local ok,v=pcall(require('campus.system').capabilities,bus)
    bus:close()
    assert(ok,v)
    return v
end
function M.run()
    -- 仅在存在待恢复标记时尝试把 HNAT hook 拉回 1，正常巡检保持只读不写入。
    require('campus.hnat').restore_pending()
    local s=assert(U.load(F.path),'forwarding_state_missing')
    assert(not s.pending and not s.need_hnat_flush,'transaction_pending')
    local doc=assert(F.read(),'forwarding_table_missing')
    F.owned(doc,s)
    F.foreign_marks()
    local caps=M.capabilities()
    assert(not caps.offload_conflict,'offload_conflict')
    assert(caps.ready,'dependencies_missing')
    local c=F.context()
    assert(U.equal(s.topology,{ingress=c.ingress,local4=c.local4,parent=c.cfg.global.parent,portal_hosts=c.portal_hosts,shadow_wans=c.shadow_wans}),'topology_changed')
    local fw=assert(F.read('fw4'),'forwarding_fw4_read_failed')
    R.check_policy()
    for _,ctrl in ipairs(s.controls or {}) do
        local name='cp_'..ctrl.id
        local o=c.outlets[name]
        assert(o and o.valid and o.device==ctrl.device and o.ifindex==ctrl.ifindex and o.ip==ctrl.ip,'forwarding_identity_changed')
        if s.members[name] then
            o.mark_id=s.members[name].mark_id
            F.fw4(c,o,fw)
        end
        R.readonly(o.slot,o)
    end
    local saved=U.load('/var/run/campus-portal/runtime-state.json')
    assert(saved and U.equal(saved,s.runtime),'bucket_drift')
    c.controls=s.controls
    F.render(c,s,false)
    assert(U.equal(saved,s.runtime),'bucket_drift')
    return {code='ok',state='ok',drift=false}
end
return M
