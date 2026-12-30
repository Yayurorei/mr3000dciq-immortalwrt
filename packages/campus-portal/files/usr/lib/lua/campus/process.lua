local n=require("nixio")
local U=require("campus.util")
local M={}
local handles={}
local EINTR=(n.const and n.const.EINTR) or 4
local function close(f) if f then handles[f]=nil;pcall(f.close,f) end end
function M.spawn(argv,input,timeout,env,limits)
    assert(type(argv[1])=="string" and argv[1]:sub(1,1)=="/")
    limits=limits or {}
    local input_limit=limits.input or 8192
    assert(type(input_limit)=="number"and input_limit>=1 and input_limit<=262144 and input_limit==math.floor(input_limit),"invalid_input_limit")
    input=input or "";assert(#input<=input_limit)
    for _,key in ipairs({'out','err'})do
        local value=limits[key]or(key=='out'and 16384 or 8192)
        assert(type(value)=='number'and value==math.floor(value)and value>=1 and value<=(key=='out'and 524288 or 8192),'invalid_output_limit')
    end
    local ir,iw=assert(n.pipe()); local r,w=assert(n.pipe()); local er,ew=assert(n.pipe())
    for _,f in ipairs({ir,iw,r,w,er,ew})do handles[f]=true end
    local grouped=os.getenv("CAMPUS_WORKER")~="1"
    local pid=n.fork()
    if not pid then for _,f in ipairs({ir,iw,r,w,er,ew})do close(f)end;error("fork_failed")end
    if pid==0 then
        if grouped then n.setsid()end
        n.dup(ir,n.stdin);n.dup(w,n.stdout);n.dup(ew,n.stderr)
        for f in pairs(handles)do pcall(f.close,f)end
        if env then for k,v in pairs(env)do n.setenv(k,v)end end
        n.exec(unpack(argv));os.exit(127)
    end
    close(ir);close(w);close(ew)
    r:setblocking(false);er:setblocking(false);iw:setblocking(false)
    local job={out_limit=limits.out or 16384,err_limit=limits.err or 8192,pid=pid,grouped=grouped,r=r,er=er,iw=iw,input=input,offset=0,out="",err="",deadline=U.now()+(timeout or 10)}
    return job
end
function M.cancel(job,reason)
    if not job.killed then if job.grouped then n.kill(-job.pid,9)end;n.kill(job.pid,9);job.killed=reason or "cancelled" end
    close(job.iw);job.iw=nil
end
local function drain(job,key,field,limit)
    local f=job[key];if not f then return end
    while true do
        local data,errno
        repeat data,errno=f:read(4096) until data or errno~=EINTR or U.now()>=job.deadline
        if not data then break end
        if data=="" then close(f);job[key]=nil;break end
        job[field]=job[field]..data
        if #job[field]>limit then
            job[field]=job[field]:sub(1,limit);M.cancel(job,"response_limit");break
        end
    end
end
function M.poll(job)
    if job.iw then
        if job.offset<#job.input then
            local count=job.iw:write(job.input,job.offset)
            if count then job.offset=job.offset+count end
        end
        if job.offset>=#job.input or job.killed then close(job.iw);job.iw=nil;job.input="" end
    end
    drain(job,"r","out",job.out_limit);drain(job,"er","err",job.err_limit)
    local pid,reason,code=n.waitpid(job.pid,"nohang")
    -- Interrupted waitpid has not reaped the child. Still enforce its deadline.
    if not pid and reason==10 then
        -- ECHILD: do not signal an already reaped (possibly reused) PID.
        close(job.r);close(job.er);close(job.iw)
        return {reason='child_reaped',code=-1,out=job.out,err=job.err}
    end
    -- A delayed poll must reap a completed command before declaring it overdue.
    if not pid and U.now()>=job.deadline then M.cancel(job,"timeout")end
    if pid then
        if job.grouped then n.kill(-job.pid,9)end
        drain(job,"r","out",job.out_limit);drain(job,"er","err",job.err_limit)
        close(job.r);close(job.er);close(job.iw)
        job.r=nil;job.er=nil;job.iw=nil;job.input=""
        return {code=code,reason=job.killed or reason,out=job.out,err=job.err}
    end
end
function M.run(argv,input,timeout,env,limits)
    local job=M.spawn(argv,input,timeout,env,limits)
    while true do local result=M.poll(job);if result then return result end;n.nanosleep(0,3000000)end
end
function M.ok(argv,input,timeout,env,limits)
    local r=M.run(argv,input,timeout,env,limits)
    return r.code==0 and r.reason=="exited",r
end
return M
