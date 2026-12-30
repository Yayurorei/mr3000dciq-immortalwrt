local U=require('campus.util')
local M={}
function M.new(id,slot,version)
    return {id=id,slot=slot,config_ver=version,link_identity_ver=0,ifindex=0,task_seq=0,tasks={},
        state='down',code='wait_link',maintenance='',authenticated=false,online=false,
        failures=0,retries=0,next_at=0,probes={}}
end
function M.ticket(s,kind,deadline)
    s.task_seq=s.task_seq+1
    s.tasks[kind]=s.task_seq
    return {kind=kind,config_ver=s.config_ver,slot=s.slot,link_identity_ver=s.link_identity_ver,
        ifindex=s.ifindex,task_seq=s.task_seq,deadline=deadline}
end
function M.valid(s,t,now)
    return now<=t.deadline and s.config_ver==t.config_ver and s.slot==t.slot
        and s.link_identity_ver==t.link_identity_ver and s.ifindex==t.ifindex and s.tasks[t.kind]==t.task_seq
end
function M.observe(s,l,now)
    local identity={ip=l.ip,gateway=l.gateway,mask=l.mask,device=l.device,mac=l.mac,ifindex=l.ifindex,valid=l.valid,reason=l.reason}
    if U.equal(identity,s.identity) then return false end
    s.identity=identity;s.link_identity_ver=s.link_identity_ver+1;s.ifindex=l.ifindex
    s.tasks={};s.online=false;s.authenticated=false;s.failures=0;s.retries=0;s.confirm=nil
    s.offline=0;s.reachable=nil;s.detected=nil;s.next_at=now;s.retry_at=now
    s.state=l.valid and 'recovering' or 'down'
    s.code=l.valid and 'recovery_verifying' or l.reason or 'wait_link'
    s.maintenance=l.valid and '' or s.code
    return true
end
function M.probe(s,r,now,g,confirmed,peer)
    s.last_check=now;s.last_check_ts=os.time();s.probes=r.probes or {}
    s.next_at=now+g.interval
    s.confirm=nil
    if r.code=='local_probe_error' then s.code=r.code;return end
    if r.success then
        s.reachable=true;s.detected=nil;s.failures=0;s.probe_source=r.source;s.rtt_ms=r.rtt_ms
        if s.authenticated and not s.force then
            if not s.online then s.last_recovery=now end
            s.online=true;s.ever_online=true;s.state='healthy';s.code='online';s.retries=0;s.need_login=nil
            if s.maintenance~='generation_exhausted' and s.maintenance~='conntrack_cleanup_failed' then s.maintenance='' end
        else s.state='recovering';s.code='recovery_verifying';s.need_status=true end
        return
    end
    s.failures=s.failures+1;s.last_failure=now
    if not confirmed then
        s.state='suspect';s.code='probe_failed';s.confirm=true;s.next_at=now+.3
        return
    end
    s.reachable=false;s.detected=now;s.need_status=true
    if peer or not s.online then
        s.online=false;s.state='down';s.code='outlet_transport_failed'
    else
        s.state='suspect';s.code='health_unconfirmed'
    end
end
function M.portal(s,r,now,g)
    if r.kind=='online' then
        s.authenticated=true;s.offline=0;s.need_login=nil
        if not s.online then s.next_at=now end
    elseif r.kind=='offline' then
        s.offline=(s.offline or 0)+1
        -- A single contradictory portal response never evicts a healthy link.
        if s.reachable and s.authenticated then
            s.maintenance='portal_inconsistent';s.need_status=true;s.retry_at=now+g.retry_initial
        elseif s.offline>=2 then
            s.authenticated=false;s.online=false;s.state='down';s.code=r.code;s.need_login=true
        else s.need_status=true;s.retry_at=now+1 end
    else s.need_status=true;s.retry_at=now+g.retry_initial;s.maintenance=r.code end
end
function M.login(s,r,now,g)
    s.force=nil;s.need_login=nil;s.offline=0
    if r.kind=='accepted' then
        s.authenticated=true;s.need_status=nil;s.state='recovering';s.maintenance='';s.next_at=now;s.retry_at=now+g.retry_initial
    else
        s.retries=s.retries+1;s.maintenance=r.code;s.need_status=true
        s.retry_at=now+math.min(g.retry_max,g.retry_initial*2^math.min(12,s.retries-1))
    end
end
return M
