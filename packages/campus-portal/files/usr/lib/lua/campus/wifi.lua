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
    if sta~='apcli0' and sta~='apclix0' then return 'client_missing' end
    local leased=false
    for _,a in ipairs(n.getifaddrs() or {}) do
        if a.name==sta and U.ip(a.addr) and a.addr~='0.0.0.0' then leased=true;break end
    end
    if not leased then return 'no_lease' end
    local pid=tonumber((U.read(M.pid_prefix..sta..'.pid',32) or ''):match('^%s*(%d+)%s*$'))
    if not pid or pid<=1 or pid>4194304 then return 'client_missing' end
    local cmd=U.read('/proc/'..pid..'/cmdline',4096) or ''
    local program=(cmd:match('^([^%z]+)') or ''):match('[^/]+$')
    if program~='udhcpc'
        or not (cmd:find('\0-i\0'..sta..'\0',1,true) or cmd:find('\0-i'..sta..'\0',1,true))
        or not n.kill(pid,0) then return 'client_missing' end
    if not n.kill(pid,(n.const or {}).SIGUSR2 or 12) then return 'release_failed' end
    M.sleep(0,300000000)
    return 'release_sent'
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
    if not w.associated then
        -- 输出缺行或截断不能证明断链，只有驱动明确报告未关联才立即摘口。
        local ap=(info.out or ''):gsub('ESSID:"[^\r\n]*"',''):match('Access Point:%s*(%S+)')
        if ap and (ap=='Not-Associated' or ap=='00:00:00:00:00:00' or ap:lower()=='ff:ff:ff:ff:ff:ff') then
            return false,'wait_link',w
        end
        return false,'bssid_status_unavailable'
    end
    if pinned(o) and w.bssid~=o.bssid:lower() then return false,'bssid_mismatch',w end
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

-- 日常检查不能写驱动，mt_wifi 设置 AutoConnect=0 会直接关闭 STA。
function M.check(q)
    if not U.wireless(q.config) then return true end
    if M.reloading() then return false,'wireless_reloading' end
    local sta=assert(U.radios[q.outlet.radio],'unsupported_radio').sta
    local ok,result=pcall(P.run,command(sta),'',2)
    if not ok then return false,'bssid_status_unavailable' end
    return validate(q.outlet,result)
end

-- 普通 ifup/ifdown 只催一次复查。实例替换后旧任务的结果和历史关联均不可复用。
function M.reset(e,hotplug)
    e.wifi_next=0
    if hotplug then return end
    if e.wifi_job then P.cancel(e.wifi_job);e.wifi_discard=true end
    e.wifi=nil;e.wifi_error=nil;e.wifi_pending=nil;e.wifi_misses=0
end

local transient={bssid_status_unavailable=true,ssid_status_unavailable=true,wireless_reloading=true}
-- 只按真实采样计数，不能让 40ms 调度循环消耗宽限。宽限内保留转发，暂停认证。
function M.record(e,now,code,w)
    -- 认证任务先返回时，丢弃尚未回收的旧采样，防止旧结果覆盖新发现的漫游。
    if e.wifi_job then P.cancel(e.wifi_job);e.wifi_discard=true end
    local before,previous=e.wifi,e.wifi_error
    e.wifi_next=now+2
    if transient[code] then
        e.wifi_misses=(e.wifi_misses or 0)+1
        if e.wifi_misses<=3 and before and before.associated and not previous then
            e.wifi_pending=code
            return false
        end
        w=nil
    else
        e.wifi_misses=0
    end
    e.wifi_pending=nil
    e.wifi=w;e.wifi_error=code
    return previous~=code or not before or not w or before.bssid~=w.bssid or before.ssid~=w.ssid
end

function M.monitor(e,now,reloading)
    if e.wifi_job then
        local result=P.poll(e.wifi_job)
        if not result then return false end
        e.wifi_job=nil
        if e.wifi_discard then e.wifi_discard=nil
        else
            local _,code,w=validate(e.outlet,result)
            local changed=M.record(e,now,code,w)
            -- 超时本身已消耗两秒，复核按上次发起时间排队，避免重复等待。
            if e.wifi_pending then e.wifi_next=(e.wifi_started or now)+2 end
            return changed
        end
    end
    if e.link.ifindex==0 or now<(e.wifi_next or 0) or (e.job and e.task=='wifi_recover') then return false end
    if reloading==nil then reloading=M.reloading() end
    if reloading then return M.record(e,now,'wireless_reloading') end
    local ok,job=pcall(P.spawn,command(e.link.device),'',2)
    if not ok then return M.record(e,now,'bssid_status_unavailable') end
    e.wifi_job=job;e.wifi_started=now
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

function M.reconnect(q,address_ready)
    local deferred={control=true,code='wireless_reloading',wifi_attempted=false}
    if M.reloading() then return deferred end
    local o=q.outlet
    local radio=assert(U.radios[o.radio],'unsupported_radio')
    local sta=radio.sta
    local index=q.ticket and q.ticket.ifindex or U.ifindex(sta)
    local function unchanged()
        return index>0 and U.ifindex(sta)==index
    end
    local release
    local function outcome(stage,code)
        return {control=true,code=code or (stage=='complete' and 'wifi_recovery' or 'wifi_recovery_failed'),
            release=release,wifi_attempted=true,recovery_stage=stage}
    end
    -- 黑洞时旧地址和关联都还在。缺地址时也必须等 IP 和网关真的补齐才可取消重连。
    local function recovered(matches)
        if q.blackhole or not matches then return end
        local waiting=q.dhcp_stuck or (q.link and q.link.reason=='wait_address')
        if waiting and not (address_ready and address_ready()) then return end
        if q.link and q.link.reason=='wait_link' and not (U.read('/sys/class/net/'..sta..'/carrier',8) or ''):match('^1') then return end
        return {code='link_recovered',wifi_attempted=false}
    end
    if not unchanged() then return outcome('identity','identity_changed') end
    local matches,_,w=validate(o,P.run(command(sta),'',2))
    local done=recovered(matches)
    if done then return done end
    local current,wanted=w and w.channel
    if pinned(o) then
        if matches and current then wanted=current
        else
            wanted=target(radio,o)
            if not wanted then return outcome('scan','bssid_target_missing') end
            -- 扫描可能改变信道，关闭 STA 前重读。同信道写入会被驱动拒绝。
            local linked,_,latest=validate(o,P.run(command(sta),'',2))
            done=recovered(linked)
            if done then return done end
            current=latest and latest.channel
            if not current then
                local ap=P.run(command(radio.ap),'',2)
                if ap.code==0 then current=channel(ap.out or '') end
            end
            if not current then return outcome('channel','bssid_status_unavailable') end
        end
    end
    if M.reloading() then return deferred end
    if not unchanged() then return outcome('identity','identity_changed') end
    -- 旧 AP 仍在线时先退租，失败只记事件，不阻塞重连。
    local sent,result=pcall(M.release_dhcp,sta)
    release=sent and result or 'release_failed'
    if M.reloading() then deferred.release=release;return deferred end
    if not unchanged() then return outcome('identity','identity_changed') end
    local function configure()
        if pinned(o) and not set(sta,'ApCliAutoConnect=0') then return 'lock' end
        local reason=q.blackhole and 'portal_unreachable' or q.dhcp_stuck and 'dhcp_stuck' or (q.link and q.link.reason) or 'wait_link'
        pcall(n.syslog,'warning','campus-portal: '..(o.id or sta)..' '..sta..' 关闭 STA 并重连，原因 '..reason)
        if not set(sta,'ApCliEnable=0') then return 'disable' end
        if wanted and current~=wanted and not set(sta,'Channel='..wanted) then return 'channel' end
        if wanted and not set(sta,'ApCliBssid='..o.bssid) then return 'bssid' end
        return 'complete'
    end
    -- 任一写入即使报错也可能已经关闭 STA，所有分支统一收尾。
    local ok,stage=pcall(configure)
    local called,up=pcall(set,sta,'ApCliEnable=1')
    return outcome((not called or not up) and 'enable' or not ok and 'configure' or stage)
end

return M
