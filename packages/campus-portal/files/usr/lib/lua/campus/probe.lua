-- The ping hosts are DNS resolvers. Some OpenWrt nixio builds cannot bind
-- raw ICMP by source address (getaddrinfo EAI_SERVICE). Use a source-bound
-- DNS A query with a random ID and a separate nonblocking TCP/443 control.
local n=require('nixio')
local U=require('campus.util')
local DNS=require('campus.dns')
local M={}
local EINTR=(n.const and n.const.EINTR) or 4
local function word(v) return string.char(math.floor(v/256),v%256) end
function M.targets(g,confirm)
    local list={{host=g.ping_host,source='primary',protocol='dns'}}
    if confirm then
        local seen={[g.ping_host]=true}
        for _,k in ipairs({'ping_fallback','ping_extra'}) do
            if U.ip(g[k]) and not seen[g[k]] then
                list[#list+1]={host=g[k],source=k,protocol='dns'}
                seen[g[k]]=true
            end
        end
        list[#list+1]={host=g.tcp_probe_host~='' and g.tcp_probe_host or '110.242.68.66',protocol='tcp',source='tcp_control'}
    end
    return list
end
local function finish(p,ok,code,now)
    if p.fd then p.fd:close();p.fd=nil end
    p.done=true
    p.result={success=ok,source=p.source,host=p.host,protocol=p.protocol,code=code,elapsed=now-p.start}
end
local function connect(p,ip)
    local tcp=p.protocol=='tcp'
    p.fd=assert(n.socket('inet',tcp and 'stream' or 'dgram'))
    assert(p.fd:setblocking(false))
    assert(p.fd:bind(ip,0))
    p.events=n.poll_flags(tcp and 'out' or 'in')
    if tcp then
        local ok,e=p.fd:connect(p.host,443)
        if ok then finish(p,true,'ok',U.now())
        elseif e~=n.const.EINPROGRESS and e~=n.const.EAGAIN then
            finish(p,false,e==111 and 'tcp_refused' or 'local_probe_error',U.now())
        end
    else
        p.id=tonumber(U.token():sub(1,4),16)
        local data=word(p.id)..word(256)..word(1)..string.rep('\0',6)..'\3www\7example\3com\0'..word(1)..word(1)
        assert(p.fd:sendto(data,p.host,53)==#data)
    end
end
function M.start(pool,ip,g,confirm,callback)
    local now=U.now()
    -- 有线保留快速摘口窗口，无线按配置等待，避免短时空口拥塞被误判为掉线。
    local timeout=U.wireless(g) and g.ping_timeout or math.min(g.ping_timeout,confirm and .85 or .75)
    local group={callback=callback,attempts=M.targets(g,confirm),deadline=now+timeout}
    pool[#pool+1]=group
    for _,p in ipairs(group.attempts) do
        p.start=now
        if not pcall(connect,p,ip) then finish(p,false,'local_probe_error',now) end
    end
    return group
end
local function ready(p,now)
    if p.protocol=='tcp' then
        local err=p.fd:getopt('socket','error')
        local ok=err==0 and p.fd:getpeername()~=nil
        local code=ok and 'ok' or (err==105 or err==24 or not err) and 'local_probe_error' or 'tcp_failed'
        finish(p,ok,code,now)
    else
        local data,host,port=p.fd:recvfrom(4096)
        if data and host==p.host and port==53 and DNS.parse(data,p.id) then finish(p,true,'ok',now)
        elseif not data and host~=EINTR and host~=n.const.EAGAIN then finish(p,false,'local_probe_error',now) end
    end
end
function M.poll(pool,ms)
    local fds={}
    local start=#pool>0 and U.now()
    for _,group in ipairs(pool) do
        ms=math.min(ms,math.max(0,math.ceil((group.deadline-start)*1000)))
        for _,p in ipairs(group.attempts) do
            if p.fd then fds[#fds+1]={fd=p.fd,events=p.events,probe=p,deadline=group.deadline} end
        end
    end
    -- A route-check child can exit while poll sleeps. Let the outer loop
    -- reap it and poll again. Never consume revents from an interrupted call
    -- or skip the absolute deadline settlement below.
    local count,errno=n.poll(fds,ms)
    if #pool==0 then return end
    local now=U.now()
    for _,item in ipairs(fds) do
        if now<item.deadline and ((count==nil and errno~=EINTR) or
            (count and count>0 and item.revents and item.revents~=0 and not pcall(ready,item.probe,now))) then
            finish(item.probe,false,'local_probe_error',now)
        end
    end
    for i=#pool,1,-1 do
        local group=pool[i]
        local attempts,success,localError,done={},nil,false,true
        for _,p in ipairs(group.attempts) do
            if not p.done and now>=group.deadline then finish(p,false,'timeout',now) end
            if not p.done then done=false
            else
                attempts[#attempts+1]=p.result
                if p.result.success then success=p.result end
                if p.result.code=='local_probe_error' then localError=true end
            end
        end
        if done or success then
            for _,p in ipairs(group.attempts) do if p.fd then p.fd:close() end end
            table.remove(pool,i)
            group.callback({success=success~=nil,code=success and 'ok' or localError and 'local_probe_error' or 'probe_failed',
                rtt_ms=success and success.elapsed*1000,source=success and success.source,probes=attempts},now)
        end
    end
end
return M
