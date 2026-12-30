-- 只管理硬件流控包的公开选项，不接管 LAN、分流标记和无线配置。
local U=require('campus.util')
local S=require('campus.system')
local P=require('campus.process')
local M={}
local package_name='hqos_tier'
local ctl='/usr/sbin/hqos-tier-ctl'
local lists={bypass_ip=true,low_ip=true,game_port=true}
local tier={min_up=0,min_down=0,max_up=100,max_down=100,weight=1,resv=4}
local schema={main={enabled='0',download=100,upload=100,percent=92,bypass_ip={},low_ip={},game_port={}},
    l1=tier,l2=tier,l3=tier,l4=tier}

local function installed()
    local fs=require('nixio.fs')
    return fs.access(ctl,'x') and fs.access('/etc/config/hqos_tier','r')
end

-- 只允许十进制整数，写回前统一格式，避免 shell 将前导零按八进制解释。
local function integer(v,lo,hi,code)
    assert(type(v)=='number' or type(v)=='string' and v:match('^%d+$'),code)
    local x=tonumber(v)
    assert(x and x>=lo and x<=hi and x%1==0,code)
    return math.floor(x)
end

-- IPv6 只允许一处双冒号，尾部的点分 IPv4 占用两组。
local function ipv6(ip)
    if ip:find('.',1,true) then
        local head,tail=ip:match('^(.*:)([%d.]+)$')
        if not U.ip(tail) then return false end
        ip=head..'0:0'
    end
    if ip:find(':::',1,true) or ip:find('^:[^:]') or ip:find('[^:]:$') then return false end
    local _,gaps=ip:gsub('::','')
    local groups=0
    for group in ip:gmatch('[^:]+') do
        if #group>4 or not group:match('^%x+$') then return false end
        groups=groups+1
    end
    return gaps==0 and groups==8 or gaps==1 and groups<8
end

local function address(value,code)
    assert(type(value)=='string' and #value<=49,code)
    local ip,mask=value:match('^([%x.:]+)/(%d+)$')
    ip=ip or value
    local v4=U.ip(ip)
    assert(v4 or ipv6(ip),code)
    if mask then
        assert(#mask<=3 and not mask:match('^0%d'),code)
        integer(mask,0,v4 and 32 or 128,code)
    end
    return value
end

local function list(key,values)
    local code='invalid_hqos_'..key
    assert(type(values)=='table',code)
    local result,count={},0
    for i,v in pairs(values) do
        assert(type(i)=='number' and i>=1 and i<=#values and i%1==0,code)
        result[i]=key=='game_port' and tostring(integer(v,1,65535,code)) or address(v,code)
        count=count+1
    end
    assert(count==#values,code)
    return result
end

function M.validate(cfg)
    local code='invalid_hqos_config'
    assert(type(cfg)=='table',code)
    for id in pairs(cfg) do assert(schema[id],code) end
    for id,fields in pairs(schema) do
        assert(type(cfg[id])=='table',code)
        for k in pairs(cfg[id]) do assert(fields[k]~=nil,code) end
    end
    local m=cfg.main
    assert(m.enabled=='0' or m.enabled=='1','invalid_hqos_enabled')
    local result={main={enabled=m.enabled,
        download=integer(m.download,1,1000,'invalid_hqos_bandwidth'),
        upload=integer(m.upload,1,1000,'invalid_hqos_bandwidth'),
        percent=integer(m.percent,50,100,'invalid_hqos_percent')}}
    for key in pairs(lists) do result.main[key]=list(key,m[key]) end
    -- 上下行使用不同的硬件调度器，保底预算也必须分开累计。
    local up,down=0,0
    for i=1,4 do
        local id='l'..i
        local t=cfg[id]
        local err='invalid_hqos_tier'
        local clean={min_up=integer(t.min_up,0,100,err),min_down=integer(t.min_down,0,100,err),
            max_up=integer(t.max_up,1,100,err),max_down=integer(t.max_down,1,100,err),
            weight=integer(t.weight,1,15,err),resv=integer(t.resv,1,4,err)}
        assert(clean.min_up<=clean.max_up and clean.min_down<=clean.max_down,err)
        up=up+clean.min_up
        down=down+clean.min_down
        result[id]=clean
    end
    assert(up<=100 and down<=100,'invalid_hqos_sum')
    return result
end

local function read(bus,sid)
    local ok,r=pcall(S.uci,bus,sid,'get',{config=package_name})
    assert(ok and type(r.values)=='table','hqos_read_failed')
    for id in pairs(schema) do assert(r.values[id],'hqos_read_failed') end
    return r.values
end

local function public(raw)
    local cfg=U.copy(schema)
    for id,fields in pairs(cfg) do
        for k,default in pairs(fields) do
            local v=raw[id][k]
            if v~=nil then
                if lists[k] then fields[k]=type(v)=='table' and U.copy(v) or {v}
                elseif type(default)=='number' then fields[k]=tonumber(v) or v
                else fields[k]=v end
            end
        end
    end
    return cfg
end

local function ipv4_key(ip)
    local a,b,c,d=ip:match('^(%d+)%.(%d+)%.(%d+)%.(%d+)$')
    if not a then return 0 end
    return ((tonumber(a)*256+tonumber(b))*256+tonumber(c))*256+tonumber(d)
end

-- 读取局域网在线设备列表（DHCP 租约优先，补充 ARP 表中的静态 IP），供白名单下拉框选择。
local function lan_hosts(lan)
    local seen,list={},{}
    local leases=U.read('/tmp/dhcp.leases',131072) or ''
    for line in leases:gmatch('[^\r\n]+') do
        local _,mac,ip,host=line:match('^(%S+)%s+(%S+)%s+(%S+)%s+(%S+)')
        if ip and U.ip(ip) and not seen[ip] then
            local name=(host and host~='*') and host or ''
            seen[ip]={ip=ip,name=name,mac=(mac or ''):lower()}
            list[#list+1]=seen[ip]
        end
    end
    local arp=U.read('/proc/net/arp',131072) or ''
    for line in arp:gmatch('[^\r\n]+') do
        local ip,_,flags,mac,_,dev=line:match('^(%S+)%s+(%S+)%s+(%S+)%s+(%S+)%s+(%S+)%s+(%S+)')
        if ip and U.ip(ip) and flags~='0x0' and (not lan or lan=='' or dev==lan) and not seen[ip] then
            seen[ip]={ip=ip,name='',mac=(mac or ''):lower()}
            list[#list+1]=seen[ip]
        end
    end
    table.sort(list,function(a,b) return ipv4_key(a.ip)<ipv4_key(b.ip) end)
    return list
end

local function validate_capacities(caps)
    if caps==nil then return nil end
    assert(type(caps)=='table','invalid_capacity')
    local clean={}
    for id,row in pairs(caps) do
        assert(U.id(id) and type(row)=='table','invalid_capacity')
        clean[id]={
            download_mbps=integer(row.download_mbps,1,10000,'invalid_capacity'),
            upload_mbps=integer(row.upload_mbps,1,10000,'invalid_capacity')
        }
    end
    return clean
end

function M.status(bus)
    if not installed() then return {installed=false} end
    local raw=read(bus)
    local cfg=public(raw)
    -- 旧版控制脚本没有 status-json，不能因此禁止配置或虚报零丢包。
    local called,ok,r=pcall(P.ok,{ctl,'status-json'},'',3)
    local runtime
    if called and ok and r then
        local data=U.decode(r.out)
        if data and type(data.queues)=='table' then runtime=data end
    end
    local lan=(raw.main and type(raw.main.lan)=='string' and raw.main.lan~='') and raw.main.lan or 'br-lan'
    return {installed=true,config=cfg,runtime=runtime,hosts=lan_hosts(lan)}
end

-- 按白名单覆盖字段。清空列表和恢复原来不存在的选项都要用 delete。
local function write(bus,sid,src,dst)
    for id,fields in pairs(schema) do
        local values={}
        for k in pairs(fields) do
            local value=dst[id][k]
            if value==nil or type(value)=='table' and not next(value) then
                local current=src[id][k]
                if current~=nil and (type(current)~='table' or next(current)) then
                    S.uci(bus,sid,'delete',{config=package_name,section=id,option=k})
                end
            else
                values[k]=type(value)=='table' and value or tostring(value)
            end
        end
        if next(values) then S.uci(bus,sid,'set',{config=package_name,section=id,values=values}) end
    end
    S.uci(bus,sid,'commit',{config=package_name})
end

local function reload()
    local called,ok=pcall(P.ok,{ctl,'reload'},'',10)
    return called and ok
end

function M.save(bus,raw)
    if not installed() then return {installed=false} end
    local decoded=U.decode(raw)
    assert(type(decoded)=='table','invalid_hqos_config')
    local caps=validate_capacities(decoded.outlet_capacities)
    local clean_input=U.copy(decoded)
    clean_input.outlet_capacities=nil
    local cfg=M.validate(clean_input)
    -- 独立会话防止一起提交浏览器中尚未应用的网络配置。
    local sid=assert(S.call(bus,'session','create',{timeout=60}).ubus_rpc_session,'session_failed')
    local ok,err=pcall(function()
        local grants={{package_name,'read'},{package_name,'write'}}
        if caps and next(caps) then
            grants[#grants+1]={'campus_portal','read'}
            grants[#grants+1]={'campus_portal','write'}
        end
        S.call(bus,'session','grant',{ubus_rpc_session=sid,scope='uci',objects=grants})
        local backup=U.copy(read(bus,sid))
        assert(pcall(write,bus,sid,backup,cfg),'hqos_write_failed')
        if not reload() then
            assert(pcall(write,bus,sid,cfg,backup),'hqos_restore_failed')
            reload()
            error('hqos_apply_failed',0)
        end
        -- 同步更新多拨出口上下行容量，仅改 campus_portal UCI，不触发无线重载。
        if caps and next(caps) then
            local cp=S.uci(bus,sid,'get',{config='campus_portal'}).values or {}
            local dirty=false
            for id,row in pairs(caps) do
                local sec=cp[id]
                if sec and sec['.type']=='outlet' then
                    local dl,ul=tostring(row.download_mbps),tostring(row.upload_mbps)
                    if tostring(sec.download_mbps)~=dl or tostring(sec.upload_mbps)~=ul then
                        S.uci(bus,sid,'set',{config='campus_portal',section=id,
                            values={download_mbps=dl,upload_mbps=ul}})
                        dirty=true
                    end
                end
            end
            if dirty then S.uci(bus,sid,'commit',{config='campus_portal'}) end
        end
    end)
    pcall(bus.call,bus,'session','destroy',{ubus_rpc_session=sid})
    if not ok then error(err,0) end
    return {installed=true,ok=true,config=cfg,outlet_capacities=caps}
end

return M
