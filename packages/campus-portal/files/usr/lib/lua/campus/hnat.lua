-- HNAT 属于固件。只在已启用且确有成员退出时短暂切换一次，不改硬件队列。
local U=require('campus.util')
local M={lock_path='/var/run/campus-portal/hnat.lock'}
local root='/sys/kernel/debug/hnat/'
M.all_entry_path=root..'all_entry'
local hook=root..'hook_toggle'
local pending_restore='/var/run/campus-portal/hnat-pending-restore'
-- 上游 mtk_hnat 读取 qos_toggle 仅打印内核日志返回空串，优先按 QDMA 调度器 EN 列判定 HQoS。
local sch_files={'qdma_sch2','qdma_sch3','qdma_sch0','qdma_sch1'}
-- 写 0 与写回 1 之间留出短延时等待硬件表排空；可由测试替换以加速。
M.flush_delay_ns=200000000

-- 保留 NAT 前后的完整地址和端口，同一个 PPE 槽位换流后不能沿用旧计数。
local tuple_pattern='|(SIP=([%d.]+)%(sp=%d+%)%->DIP=([%d.]+)%(dp=%d+%)'
    ..'=>NSIP=([%d.]+)%(sp=%d+%)%->NDIP=([%d.]+)%(dp=%d+%))'
local function read_traffic(file,prev,ip_map,now)
    local current={at=now,flows={},ips={}}
    for ip in pairs(ip_map) do current.ips[ip]=true end
    local rates={}
    local dt=prev and now-prev.at or 0
    local function account(ip,dir,key,bytes,state)
        local outlet=ip_map[ip]
        if not outlet then return end
        current.flows[key]=bytes
        local rate=rates[outlet]
        if not rate then rate={rx=0,tx=0};rates[outlet]=rate end
        -- 启动、时钟回退或出口刚换 IP 时，只记录基线。
        if dt<=0 or not prev.ips[ip] then return end
        local old=prev.flows[key]
        if old and bytes>=old then
            -- 已知流即使刚转为 FIN 或 UNBIND，也要计入最后一段流量。
            rate[dir]=rate[dir]+(bytes-old)
        elseif state=='BIND' then
            -- 新流或计数器回绕时仅接纳已绑定的流，忽略残留表项。
            rate[dir]=rate[dir]+bytes
        end
    end
    for line in file:lines() do
        local bytes=tonumber(line:match('^%s*bytes=(%d+)|'))
        local ppe,index,state=line:match('|ppe=(%d+)|index=(%d+)|state=(%u+)|')
        local tuple,sip,dip,nsip,ndip=line:match(tuple_pattern)
        if bytes and ppe and tuple then
            local key=ppe..':'..index..':'..tuple
            if dip~=ndip then account(dip,'rx',key,bytes,state) end
            if sip~=nsip then account(nsip,'tx',key,bytes,state) end
        end
    end
    -- 各流独立求增量，已老化出表的流不会抵消其他流的增长。
    if dt>0 then
        for _,rate in pairs(rates) do
            rate.rx=rate.rx*8e-6/dt
            rate.tx=rate.tx*8e-6/dt
        end
    end
    return rates,current
end

-- ip_map 将当前出口 IP 映射到出口对象。只读累计流表，整轮读取失败就丢弃基线。
function M.sample_traffic(prev,ip_map,now)
    if not next(ip_map) then return {},nil end
    local file=io.open(M.all_entry_path,'r')
    if not file then return {},nil end
    local ok,rates,current=pcall(read_traffic,file,prev,ip_map,now)
    file:close()
    if not ok then return {},nil end
    return rates,current
end

local function enabled(path)
    local value=(U.read(path,512) or ''):lower()
    if value:find('disabled',1,true) then return false end
    return value:match('%f[%a]enabled%f[%A]')~=nil or value:match('^%s*1%s*$')~=nil
end
local function sch_enabled(text)
    if type(text)~='string' or text=='' then return nil end
    local seen=false
    for line in text:gmatch('[^\r\n]+') do
        local en=line:match('^%s*([01])%s+%S') or line:match('^%s*([01])%s*$')
        if en=='1' then return true end
        if en=='0' then seen=true end
    end
    if seen then return false end
    return nil
end
local function hqos_enabled()
    local seen_sch=false
    for _,name in ipairs(sch_files) do
        local state=sch_enabled(U.read(root..name,1024))
        if state==true then return true end
        if state==false then seen_sch=true end
    end
    if seen_sch then return false end
    return enabled(root..'qos_toggle')
end
local function sleep(ns)
    if not ns or ns<=0 then return end
    if M.sleep then return M.sleep(ns) end
    local ok,nixio=pcall(require,'nixio')
    if ok and type(nixio)=='table' and type(nixio.nanosleep)=='function' then
        pcall(nixio.nanosleep,math.floor(ns/1000000000),ns%1000000000)
    end
end
local function is_pending_restore()
    return (U.read(pending_restore,16) or ''):match('^1')~=nil
end
local function set_pending_restore(flag)
    if flag then
        pcall(U.mkdir,'/var/run/campus-portal')
        U.write(pending_restore,'1')
    else
        pcall(U.write,pending_restore,'0')
        pcall(os.remove,pending_restore)
    end
end
-- debugfs 不能使用临时文件替换。写入和关闭都可能返回错误。
local function toggle(value)
    local file=assert(io.open(hook,'w'))
    local ok,result=pcall(file.write,file,value..'\n')
    local closed=file:close()
    assert(ok and result and closed)
end
local function try_restore()
    local function once()
        toggle('1')
        assert(enabled(hook))
    end
    if pcall(once) or pcall(once) then
        set_pending_restore(false)
        return true
    end
    return false
end
-- 清表和崩溃恢复共用一把锁。拿锁失败时不碰硬件，异常也要释放句柄。
local function locked(mode,fn)
    local opened,fd=pcall(require('nixio').open,M.lock_path,'a','600')
    if not opened or not fd then return false end
    local ok,held=pcall(fd.lock,fd,mode)
    local result
    if ok and held then
        ok,result=pcall(fn)
        pcall(fd.lock,fd,'ulock')
    else
        ok=false
    end
    pcall(fd.close,fd)
    return ok,result
end
local function restore()
    if not is_pending_restore() then return nil end
    if enabled(hook) then
        set_pending_restore(false)
        return true
    end
    local ok=try_restore()
    pcall(function()
        require('nixio').syslog(ok and 'info' or 'warning',
            'campus-portal: '..(ok and 'hnat_restored' or 'hnat_restore_failed'))
    end)
    return ok
end
function M.restore_pending()
    -- 巡检不能抢在排空窗口内恢复 hook，拿到锁后还要重读残留标记。
    if not is_pending_restore() then return nil end
    local ok,result=locked('tlock',restore)
    if ok then return result end
    return nil
end
function M.status()
    return {enabled=enabled(hook),debugfs=hook,hqos_enabled=hqos_enabled()}
end
function M.should_flush(global,previous,current)
    if not global or global.hnat_flush_on_failover~='1' then return false end
    for name in pairs(previous or {}) do
        if not (current and current[name]) then return true end
    end
    return false
end
local function reset()
    if is_pending_restore() and not enabled(hook) then
        return try_restore() and 'hnat_flushed' or 'hnat_flush_failed'
    end
    if not enabled(hook) then return end
    -- 写 0 前先落盘待恢复标记，确保中断或恢复失败后仍能把 hook 拉回 1。
    set_pending_restore(true)
    local off=pcall(toggle,'0')
    sleep(M.flush_delay_ns)
    -- 即使关闭时出错，也可能已写入内核，仍需恢复并允许一次重试。
    local on=try_restore()
    if not off and not on and enabled(hook) then set_pending_restore(false) end
    return off and on and 'hnat_flushed' or 'hnat_flush_failed'
end
function M.flush(global,previous,current,force)
    if not global or global.hnat_flush_on_failover~='1' then
        M.restore_pending()
        return
    end
    if not force and not M.should_flush(global,previous,current) then
        M.restore_pending()
        return
    end
    local ok,event=locked('lock',reset)
    if not ok then event='hnat_flush_failed' end
    -- 停用时守护进程可能已经退出，系统日志仍保留记录。
    if event then
        pcall(function() require('nixio').syslog(event=='hnat_flushed' and 'info' or 'warning','campus-portal: '..event) end)
    end
    return event
end
return M
