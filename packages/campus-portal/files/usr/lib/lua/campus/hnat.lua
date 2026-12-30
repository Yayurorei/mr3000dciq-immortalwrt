-- HNAT 属于固件。只在已启用且确有成员退出时短暂切换一次，不改硬件队列。
local U=require('campus.util')
local M={}
local root='/sys/kernel/debug/hnat/'
local hook=root..'hook_toggle'
local pending_restore='/var/run/campus-portal/hnat-pending-restore'
-- 上游 mtk_hnat 读取 qos_toggle 仅打印内核日志返回空串，优先按 QDMA 调度器 EN 列判定 HQoS。
local sch_files={'qdma_sch2','qdma_sch3','qdma_sch0','qdma_sch1'}
-- 写 0 与写回 1 之间留出短延时等待硬件表排空；可由测试替换以加速。
M.flush_delay_ns=200000000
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
        pcall(U.write,pending_restore,'1')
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
-- 若上次写回 1 连续失败导致 hook 留在 0，在后续状态查询/巡检/刷新周期自动尝试恢复。
function M.restore_pending()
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
function M.status()
    M.restore_pending()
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
    local ok,event=pcall(reset)
    if not ok then event='hnat_flush_failed' end
    -- 停用时守护进程可能已经退出，系统日志仍保留记录。
    if event then
        pcall(function() require('nixio').syslog(event=='hnat_flushed' and 'info' or 'warning','campus-portal: '..event) end)
    end
    return event
end
return M
