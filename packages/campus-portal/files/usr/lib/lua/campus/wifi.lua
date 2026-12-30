-- 直接读取 MT7981 关联状态，只有主动自愈才扫描目标热点。
local U=require('campus.util')
local P=require('campus.process')
local n=require('nixio')
local M={pid_prefix='/var/run/udhcpc-',sleep=n.nanosleep}

-- 某些 mtwifi 版本用 flock，它和 nixio 的 lockf 锁互不可见。
-- 只匹配同一设备上的同一 inode，避免被其他服务的锁误伤。
local function flock_busy(path)
    local fs=require('nixio.fs')
    local st=fs.stat and fs.stat(path)
    if not st or not st.ino or not st.dev then return false end
    local major=math.floor(st.dev/256)%4096
    local minor=st.dev%256+math.floor(st.dev/1048576)%4096*256
    for a,b,ino in (U.read('/proc/locks',65536) or ''):gmatch('FLOCK%s+%S+%s+WRITE%s+%S+%s+(%x+):(%x+):(%d+)') do
        if tonumber(ino)==st.ino and tonumber(a,16)==major and tonumber(b,16)==minor then return true end
    end
    return false
end

-- 锁文件会常驻，关闭句柄即释放探测锁，绝不删除文件。
function M.reloading()
    local path='/tmp/lock/mtwifi.lock'
    if not require('nixio.fs').access(path) then return false end
    local fd=n.open(path,'r')
    if not fd then return not not require('nixio.fs').access(path) end
    local free,errno=fd:lock('tlock')
    fd:close()
    -- 部分 nixio 用 lockf 实现写锁，只读句柄会返回 EBADF。
    if not free and errno==9 then
        fd=n.open(path,'r+')
        if not fd then return true end
        free=fd:lock('tlock')
        fd:close()
    end
    return not free or flock_busy(path)
end

-- 先确认 PID 没有被其他进程复用，再让 udhcpc 趁旧 AP 仍在线时单播退租。
function M.release_dhcp(sta)
    if sta~='apcli0' and sta~='apclix0' then return false end
    local pid=tonumber((U.read(M.pid_prefix..sta..'.pid',32) or ''):match('^%s*(%d+)%s*$'))
    if not pid or pid<=1 or pid>4194304 then return false end
    local cmd=U.read('/proc/'..pid..'/cmdline',4096) or ''
    local program=(cmd:match('^([^%z]+)') or ''):match('[^/]+$')
    if program~='udhcpc'
        or not (cmd:find('\0-i\0'..sta..'\0',1,true) or cmd:find('\0-i'..sta..'\0',1,true)) then return false end
    for _,a in ipairs(n.getifaddrs() or {}) do
        if a.name==sta and U.ip(a.addr) and a.addr~='0.0.0.0' then
            if not n.kill(pid,0) or not n.kill(pid,(n.const or {}).SIGUSR2 or 12) then return false end
            M.sleep(0,300000000)
            return true
        end
    end
    return false
end
local function pinned(o)
    return o.bssid and o.bssid~=''
end
local function command(sta,value)
    if value then return {'/usr/sbin/iwpriv',sta,'set',value} end
    return {'/usr/sbin/iwconfig',sta}
end
local function set(sta,value)
    return P.ok(command(sta,value),'',5)
end

-- iwconfig 常用 GHz 表示信道，2.4G 的 14 信道要单独处理。
local function channel(text)
    local ch=tonumber(text:match('Channel[:= ]+%s*(%d+)'))
    if ch and ch>=1 and ch<=196 then return ch end
    local freq,unit=text:match('Frequency[:=]%s*([%d.]+)%s*([GM])Hz')
    if not tonumber(freq) then return end
    local mhz=math.floor(tonumber(freq)*(unit=='G' and 1000 or 1)+0.5)
    if mhz==2484 then return 14 end
    if mhz>=2412 and mhz<=2472 then ch=(mhz-2407)/5
    elseif mhz>=5005 and mhz<=5980 then ch=(mhz-5000)/5
    else return end
    if ch%1==0 then return math.floor(ch) end
end

-- iwconfig 会把中文等非 ASCII 字节转义为 \xHH，解析阶段统一还原以便精确比对和上报。
local function decode_ssid(raw)
    if type(raw)~='string' then return nil end
    return (raw:gsub('\\x(%x%x)',function(hex) return string.char(tonumber(hex,16)) end))
end

function M.parse(text)
    -- 先剥离 ESSID，避免热点名称中的字段被误当成关联信息。
    local raw_ssid=text:match('ESSID:"([^\r\n]-)"%s+Nickname:') or text:match('ESSID:"([^\r\n]*)"')
    local ssid=decode_ssid(raw_ssid)
    text=text:gsub('ESSID:"[^\r\n]*"','')
    local bssid=(text:match('Access Point:%s*([%x:]+)') or ''):lower()
    if not bssid:match('^%x%x:%x%x:%x%x:%x%x:%x%x:%x%x$') or bssid=='00:00:00:00:00:00'
        or bssid=='ff:ff:ff:ff:ff:ff' then bssid='' end
    return {associated=bssid~='',bssid=bssid,channel=channel(text),ssid=ssid,
        signal=tonumber(text:match('Signal level[:=]%s*([%-+]?%d+)'))}
end

local function validate(o,info)
    if info.code~=0 or (info.reason and info.reason~='exited') then return false,'bssid_status_unavailable' end
    local w=M.parse(info.out or '')
    if pinned(o) and w.bssid~=o.bssid:lower() then return false,'bssid_mismatch',w end
    if not w.associated then return false,'wait_link',w end
    local valid_ssid=type(w.ssid)=='string' and w.ssid~='' and w.ssid:lower()~='off/any'
    if not pinned(o) then
        -- 未锁 BSSID 时必须明确观测到非空且非 off/any 的 ESSID，并与配置精确一致才允许放行。
        if not valid_ssid then return false,'ssid_status_unavailable',w end
        if o.ssid and w.ssid~=o.ssid then return false,'ssid_mismatch',w end
    elseif o.ssid and valid_ssid and w.ssid~=o.ssid then
        return false,'ssid_mismatch',w
    end
    return true,nil,w
end

-- 只在指定 BSSID 时禁止自动漫游。重复写入会打断驱动正在进行的连接。
local function lock(q,sta)
    if not pinned(q.outlet) or q.wifi_locked then return true end
    q.wifi_locked=set(sta,'ApCliAutoConnect=0')
    return q.wifi_locked
end
function M.check(q)
    if not U.wireless(q.config) then return true end
    if M.reloading() then return false,'wireless_reloading' end
    local sta=assert(U.radios[q.outlet.radio],'unsupported_radio').sta
    if not lock(q,sta) then return false,'bssid_lock_failed' end
    return validate(q.outlet,P.run(command(sta),'',2))
end

-- 守护进程仅异步读取本射频，避免 rpcd 扫描锁和慢 ioctl 阻塞另一出口探活。
function M.reset(e)
    if e.wifi_job then P.cancel(e.wifi_job);e.wifi_discard=true end
    e.wifi=nil;e.wifi_locked=false;e.wifi_error=nil;e.wifi_next=0
end
function M.monitor(e,now)
    if e.wifi_job then
        local result=P.poll(e.wifi_job)
        if not result then return false end
        e.wifi_job=nil
        if e.wifi_discard then e.wifi_discard=nil
        elseif e.locking and result.code==0 and result.reason=='exited' then
            e.wifi_locked=true
        else
            local previous=e.wifi_error
            local first=not e.wifi and not previous
            if e.locking then
                e.wifi_error='bssid_lock_failed'
            else
                local _,code,w=validate(e.outlet,result)
                e.wifi=w;e.wifi_error=code
            end
            e.wifi_next=now+2
            return first or previous~=e.wifi_error
        end
    end
    if e.link.ifindex==0 or now<e.wifi_next or (e.job and e.task=='wifi_recover') then return false end
    if M.reloading() then e.wifi_next=now+1;return false end
    -- 锁定失败后交给串行恢复队列，避免每次状态采集都重复写驱动。
    if e.wifi_error=='bssid_lock_failed' then return false end
    e.locking=pinned(e.outlet) and not e.wifi_locked
    e.wifi_job=P.spawn(command(e.link.device,e.locking and 'ApCliAutoConnect=0'),'',e.locking and 5 or 2)
    return false
end

local function target(radio,o)
    local bus=require('ubus').connect(nil,15)
    if not bus then return end
    local ok,scan=pcall(bus.call,bus,'iwinfo','scan',{device=radio.ap})
    bus:close()
    if not ok then return end
    for _,ap in ipairs(scan and scan.results or {}) do
        if ap.ssid==o.ssid and type(ap.bssid)=='string' and ap.bssid:lower()==o.bssid:lower() then
            local ch=tonumber(ap.channel)
            if ch and ch%1==0 and ch>=1 and ch<=196 then return math.floor(ch) end
        end
    end
end

function M.reconnect(q)
    local deferred={control=true,code='wireless_reloading',wifi_attempted=false}
    if M.reloading() then return deferred end
    local o=q.outlet
    local radio=assert(U.radios[o.radio],'unsupported_radio')
    local sta=radio.sta
    local function outcome(stage,code)
        return {control=true,code=code or (stage=='complete' and 'wifi_recovery' or 'wifi_recovery_failed'),
            wifi_locked=q.wifi_locked or false,wifi_attempted=true,recovery_stage=stage}
    end
    local current,wanted
    if pinned(o) then
        if not lock(q,sta) then return outcome('lock') end
        local matches,_,w=validate(o,P.run(command(sta),'',2))
        current=w and w.channel
        if matches and current then wanted=current
        else
            wanted=target(radio,o)
            if not wanted then return outcome('scan','bssid_target_missing') end
            -- 扫描可能改变信道，必须在关闭 STA 前重读；同信道写入会被驱动拒绝。
            local _,_,latest=validate(o,P.run(command(sta),'',2))
            current=latest and latest.channel
            -- STA 未关联时可能不报告频率，同射频的 AP 仍可提供当前信道。
            if not current then
                local ap=P.run(command(radio.ap),'',2)
                if ap.code==0 then current=channel(ap.out or '') end
            end
            if not current then return outcome('channel','bssid_status_unavailable') end
        end
    end
    -- 耗时扫描后再次确认接口没有重建。
    if q.ticket and U.ifindex(sta)~=q.ticket.ifindex then return outcome('identity','identity_changed') end
    if M.reloading() then return deferred end
    M.release_dhcp(sta)
    if M.reloading() then return deferred end
    if q.ticket and U.ifindex(sta)~=q.ticket.ifindex then return outcome('identity','identity_changed') end
    local function configure()
        if not set(sta,'ApCliEnable=0') then return 'disable' end
        if wanted and current~=wanted and not set(sta,'Channel='..wanted) then return 'channel' end
        if wanted and not set(sta,'ApCliBssid='..o.bssid) then return 'bssid' end
        return 'complete'
    end
    -- 即使下行 ioctl 报错，驱动仍可能已关闭 STA。
    local ok,stage=pcall(configure)
    local up=set(sta,'ApCliEnable=1')
    return outcome(not up and 'enable' or not ok and 'configure' or stage)
end

return M
