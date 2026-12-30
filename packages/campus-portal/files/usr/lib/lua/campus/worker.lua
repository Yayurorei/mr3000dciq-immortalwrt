-- 执行单个认证、恢复或转发任务，操作之前核对出口身份。
local U=require("campus.util")
local P=require("campus.process")
local Portal=require('campus.portal')
local Wifi=require('campus.wifi')
local M={}
local function link_status(q)
    local bus=assert(require("ubus").connect(nil,1))
    local link=bus:call("network.interface."..q.interface,"status",{}) or {};bus:close()
    return link
end
local function address_ready(q)
    local _,_,_,reason=U.link_address(link_status(q),q.link.device)
    return not reason
end
local function identity(q)
    local ip,mask,gateway,reason=U.link_address(link_status(q),q.link.device)
    return not reason and ip==q.link.ip and (not q.link.mask or mask==q.link.mask) and gateway==q.link.gateway
        and U.ifindex(q.link.device)==q.ticket.ifindex
end
-- 任务排队及读取门户页面时 STA 都可能换 AP，提交账号前要再次核对。
local function guard(q)
    assert(identity(q),'identity_changed')
    if U.wireless(q.config) then
        local matches,code,w=Wifi.check(q)
        if not matches then
            return {kind='temporary',code=code,wifi_error=code,wifi=w}
        end
    end
end
function M.execute(q)
    local t=q.ticket
    assert(t and t.deadline>U.now(),'task_expired')
    if q.task=='commit' then return require('campus.commit').run(q) end
    if q.task=='audit' then return require('campus.audit').run() end
    assert(U.id(q.outlet.id) and q.interface=='cp_'..q.outlet.id,'invalid_outlet')
    local dev=U.outlet_device(q.config,t.slot,q.outlet)
    assert(dev~='' and q.link.device==dev and t.ifindex>0 and U.ifindex(dev)==t.ifindex,'identity_changed')
    if q.task=='wifi_recover' then
        assert(U.wireless(q.config),'invalid_task')
        -- 黑洞出口仍有旧地址，不能用“已有地址”判定自愈；换了地址则丢弃旧任务。
        if q.blackhole and not identity(q) then return {code='identity_changed',wifi_attempted=false} end
        return Wifi.reconnect(q,function() return address_ready(q) end)
    end
    if q.task=='recover' then
        if address_ready(q) then return {code='link_recovered'} end
        local bus=assert(require('ubus').connect(nil,1))
        local _,code=bus:call('network.interface.'..q.interface,'renew',{})
        bus:close()
        assert(not code or code==0,'dhcp_recovery_failed')
        return {code='dhcp_recovery'}
    end
    local blocked=guard(q)
    if blocked then return blocked end
    if q.task=='status' then return Portal.status(q.config,q.link.ip,q.account) end
    assert(q.task=='login','invalid_task')
    local page,http=Portal.load_config(q.config,q.link.ip)
    if not page then return {kind="temporary",code="portal_config_failed",http=http,probes={}} end
    blocked=guard(q)
    if blocked then return blocked end
    local argv,input,deadline=Portal.request(Portal.login(q.config,q.account,q.outlet,q.link.ip,page),q.link.ip,q.config.auth_timeout)
    local at=U.now()
    local response=P.run(argv,input,deadline)
    local status=Portal.response(response)
    local result
    if response.code==0 and response.reason=='exited'and status==200 then result=Portal.parse(response.out)
    else result={kind='temporary',code=response.reason=='timeout'and'auth_timeout'or status and(status>=300 and status<400 and'auth_redirect'or'auth_http_error')or'portal_unreachable'}end
    -- 明确的错密响应不能被最后一次观测超时吞掉，否则会再次发送同一份凭据。
    if result.code~='credentials_rejected' then
        blocked=guard(q)
        if blocked then return blocked end
    end
    result.probes={}
    result.probes[#result.probes+1]={source='portal',success=result.kind=='accepted',code=result.code,http=status,elapsed=U.now()-at}
    return result
end
function M.run()
    local q=U.decode(io.read(65537))
    local ok,result=pcall(M.execute,q)
    if not ok then
        local code=tostring(result):match('([a-z_]+)$') or 'worker_failed'
        result={kind='temporary',error=true,code=code}
    end
    result.ticket=q and q.ticket
    io.write(require('campus.json').encode(result))
end
return M
