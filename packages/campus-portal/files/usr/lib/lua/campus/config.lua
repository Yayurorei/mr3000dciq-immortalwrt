-- 双模配置只接收白名单字段，旧版流控选项自然丢弃。
local U=require("campus.util")
local M={}
M.defaults={enabled='0',mode='wired',parent='',tcp_mode='round_robin',hnat_flush_on_failover='1',auto_reboot='0',
    portal='http://192.168.200.2:801/eportal/',portal_status_url='http://192.168.200.2/drcom/chkstatus',
    ping_host='223.5.5.5',ping_fallback='119.29.29.29',ping_extra='114.114.114.114',tcp_probe_host='223.5.5.5',
    interval=3,ping_timeout=1,status_timeout=2,auth_timeout=10,retry_initial=5,retry_max=300,vpn_only_dst4={}}
-- 无线偶发延迟更高，只替换未指定的探活默认值。
local function defaults(main)
    local g=U.copy(M.defaults)
    if U.wireless(main) then g.interval=5;g.ping_timeout=3;g.status_timeout=4 end
    return g
end
local ranges={interval={2,3600},auth_timeout={1,60},ping_timeout={1,10},status_timeout={1,30},
    retry_initial={5,3600},retry_max={5,3600}}
local function number(v,lo,hi,code)
    local n=tonumber(v)
    assert(n and n%1==0 and n>=lo and n<=hi,code)
    return n
end
local function array(t,code)
    assert(type(t)=='table',code)
    local count=0
    for k in pairs(t) do
        assert(type(k)=='number' and k%1==0 and k>=1 and k<=#t,code)
        count=count+1
    end
    assert(count==#t,code)
    return t
end
local function pin(p,ids,outlets,seen,ports)
    assert(type(p)=='table','invalid_pin')
    for _,key in ipairs({'id','enabled','scope','preferred_outlet','sticky_failover'}) do
        assert(p[key]==nil or type(p[key])=='string','invalid_pin')
    end
    local id=p.id
    if not id or id=='' then id='pin_'..U.token():sub(1,12) end
    assert(type(id)=='string' and id:match('^[a-z][a-z0-9_]*$') and id~='main' and not ids[id],'invalid_pin')
    ids[id]=true
    local scope=p.scope or 'output'
    assert(scope=='lan' or scope=='output','invalid_pin_scope')
    local pri=number(p.priority or 100,1,1000,'invalid_pin')
    assert(not seen[scope..pri],'duplicate_pin_priority')
    seen[scope..pri]=true
    local pref=p.preferred_outlet or ''
    assert(pref=='' or outlets[pref],'pin_outlet_missing')
    local enabled,sticky=p.enabled or '1',p.sticky_failover or '1'
    assert((enabled=='1' or enabled=='0') and (sticky=='1' or sticky=='0'),'invalid_pin')
    assert(type(p.name)=='string' and p.name:find('%S') and #p.name<=64 and not p.name:find('%c'),'invalid_pin')
    local port=p.inbound_udp_port
    if port==nil then port='' end
    if port~='' then
        port=number(port,1,65535,'invalid_pin')
        assert(scope=='output' and not ports[port],'invalid_pin')
        if enabled=='1' then ports[port]=true end
    end
    local k,v=p.match_type,p.match_value
    local code='invalid_pin_match'
    assert(type(v)=='string' and #v<=64,code)
    if scope=='lan' then
        if k=='src_ip' then assert(U.ip(v),code)
        elseif k=='dst_cidr' then v=assert(U.cidr(v),code)
        elseif k=='dst_port' then
            local proto,n=v:match('^(%a+):(%d+)$')
            assert(proto=='tcp' or proto=='udp',code)
            v=proto..':'..number(n,1,65535,code)
        else error(code) end
    elseif k=='fwmark' then
        local a,b=v:match('^(0[xX]%x+)/(0[xX]%x+)$')
        a,b=tonumber(a),tonumber(b)
        assert(a and b and a<=16777215 and b>0 and b<=16777215,code)
        for i=0,23 do assert(math.floor(a/2^i)%2<=math.floor(b/2^i)%2,code) end
        v=U.hex(a)..'/'..U.hex(b)
    else
        assert((k=='skgid' or k=='skuid' or k=='udp_sport') and v:match('^%d+$'),code)
        v=tostring(number(v,k=='udp_sport' and 1 or 0,k=='udp_sport' and 65535 or 4294967294,code))
    end
    return {id=id,name=p.name,enabled=enabled,scope=scope,priority=pri,match_type=k,match_value=v,
        preferred_outlet=pref,sticky_failover=sticky,inbound_udp_port=port}
end
function M.from_sections(sections,parents)
    local main=sections.main or {}
    local cfg={global=defaults(main),accounts={},outlets={},pins={}}
    if parents and not U.wireless(main) then
        local names={}
        for name in pairs(parents) do names[#names+1]=name end
        table.sort(names)
        cfg.global.parent=names[1] or ''
    end
    local sorted={};for id,s in pairs(sections)do s=U.copy(s);s.id=id;sorted[#sorted+1]=s end
    table.sort(sorted,function(a,b)
        local ai,bi=a[".index"] or 0,b[".index"] or 0
        if ai==bi then return a.id<b.id end
        return ai<bi
    end)
    for _,s in ipairs(sorted)do
        if s[".type"]=="global" then
            for k in pairs(M.defaults) do if s[k]~=nil then cfg.global[k]=s[k] end end
            if s.tcp_mode then
                for _,key in ipairs({'ping_extra','ping_fallback','tcp_probe_host'}) do cfg.global[key]=s[key] or '' end
            end
        elseif s['.type']=='pin' then
            cfg.pins[#cfg.pins+1]={id=s.id,name=s.name,enabled=s.enabled or '1',scope=s.scope or 'output',
                match_type=s.match_type,match_value=s.match_value,preferred_outlet=s.preferred_outlet or '',
                sticky_failover=s.sticky_failover or '1',priority=tonumber(s.priority or 100),
                inbound_udp_port=tonumber(s.inbound_udp_port) or s.inbound_udp_port or ''}
        elseif s[".type"]=="account" then
            cfg.accounts[#cfg.accounts+1]={id=s.id,label=s.label or s.id,username=s.username or "",
                operator=s.operator or "",password=s.password or ""}
        elseif s[".type"]=="outlet" then
            cfg.outlets[#cfg.outlets+1]={id=s.id,enabled=s.enabled or "0",account=s.account or "",
                radio=U.wireless(main) and (s.radio or "") or nil,
                ssid=U.wireless(main) and (s.ssid or "") or nil,
                bssid=U.wireless(main) and (s.bssid or "") or nil,
                encryption=U.wireless(main) and (s.encryption or "none") or nil,
                key=U.wireless(main) and (s.key or "") or nil,
                category=s.category or "computer",mac=s.mac or "",weight=tonumber(s.weight) or 1,
                download_mbps=tonumber(s.download_mbps) or 50,upload_mbps=tonumber(s.upload_mbps) or 80}
        end
    end
    for k in pairs(ranges)do cfg.global[k]=tonumber(cfg.global[k])end
    if #cfg.pins==0 and not main.tcp_mode then
        local old=U.load('/etc/campus-portal/natpierce-pin.json')
        if old then
            local o=cfg.outlets[old.slot]
            cfg.pins[1]={id='pin_np',name='皎月连',enabled='1',scope='output',match_type='skgid',
                match_value=tostring(old.gid),preferred_outlet=o and o.id or '',sticky_failover='1',priority=10,inbound_udp_port=''}
        end
    end
    return cfg
end
function M.load(bus)
    local raw=bus:call('uci','get',{config='campus_portal'})
    assert(raw and raw.values,'config_read_failed')
    local parents
    if not U.wireless(raw.values.main or {}) and not (raw.values.main or {}).parent then
        parents=require('campus.system').parents(bus,require('campus.system').snapshot(bus))
    end
    return M.from_sections(raw.values,parents)
end
local function text(s,max) return type(s)=="string" and #s<=max and not s:find("%z")end
-- 复用单播 MAC 校验（拒绝全零和多播地址）。
local mac=U.mac
local encryption={none=true,psk=true,psk2=true,['psk-mixed']=true,sae=true,['sae-mixed']=true}
-- 只允许同一出口、同一 SSID 沿用未回显的密钥。切回开放网络会清除旧密钥。
local function wireless_fields(x,o,previous,radios)
    assert(U.radios[o.radio],'invalid_radio')
    if o.enabled=='1' then
        assert(not radios[o.radio],'duplicate_radio')
        radios[o.radio]=true
    end
    assert(text(o.ssid,32) and #o.ssid>0 and not o.ssid:find('%c'),'invalid_ssid')
    assert(o.bssid==nil or o.bssid=='' or mac(o.bssid),'invalid_bssid')
    x.radio=o.radio
    x.ssid=o.ssid
    x.bssid=(o.bssid or ''):lower()
    x.encryption=o.encryption==nil and 'none' or o.encryption
    assert(encryption[x.encryption],'invalid_encryption')
    x.key=''
    if x.encryption=='none' then return end
    local key=o.key
    if (key==nil or key=='') and previous and previous.ssid==o.ssid and not o.clear_key then
        key=previous.key
    end
    assert(text(key,64) and not key:find('%c') and
        ((#key>=8 and #key<=63) or (#key==64 and key:match('^%x+$'))),'invalid_key')
    x.key=key
end
function M.validate(input,old,activation)
    assert(type(input)=="table" and type(input.global)=="table" and type(input.accounts)=="table" and type(input.outlets)=="table","invalid_config")
    assert(#input.accounts<=32,"account_limit")
    assert(#input.outlets<=10,"outlet_limit")
    array(input.accounts,'invalid_config')
    array(input.outlets,'invalid_config')
    local c={global=defaults(input.global),accounts={},outlets={},pins={}}
    local g=c.global
    for k in pairs(M.defaults) do
        local v=input.global[k]
        if v==nil and old then v=old.global[k] end
        if v~=nil then g[k]=U.copy(v) end
    end
    assert(g.enabled=='0' or g.enabled=='1','invalid_enabled')
    assert(g.mode==M.defaults.mode or U.wireless(g),'invalid_mode')
    if U.wireless(g) then
        assert(#input.outlets<=2,'outlet_limit')
        g.parent=''
    end
    assert(g.tcp_mode=='round_robin' or g.tcp_mode=='pcc','invalid_tcp_mode')
    assert(g.hnat_flush_on_failover=='0' or g.hnat_flush_on_failover=='1','invalid_hnat_flush')
    assert(g.auto_reboot=='0' or g.auto_reboot=='1','invalid_auto_reboot')
    assert(text(g.parent,15) and (g.parent:match('^[%w_.%-]+$') or ((U.wireless(g) or not activation) and g.parent=='')),'invalid_parent')
    assert(U.url(g.portal) and #g.portal<=512 and U.url(g.portal_status_url) and #g.portal_status_url<=512,'invalid_url')
    for _,key in ipairs({'ping_host','ping_extra','ping_fallback','tcp_probe_host'}) do
        assert(U.ip(g[key]) or (key~='ping_host' and g[key]==''),'invalid_ping_host')
    end
    for i,v in ipairs(array(g.vpn_only_dst4,'invalid_vpn_only_dst4')) do
        g.vpn_only_dst4[i]=assert(U.cidr(v),'invalid_vpn_only_dst4')
    end
    for k,r in pairs(ranges)do
        local v=tonumber(c.global[k]);assert(v and v==math.floor(v) and v>=r[1] and v<=r[2],"invalid_timing")
        c.global[k]=v
    end
    assert(c.global.retry_max>=c.global.retry_initial,"invalid_backoff")
    local ids,accounts,previous={},{},{}
    for _,a in ipairs(old and old.accounts or {})do previous[a.id]=a end
    for _,a in ipairs(input.accounts)do
        assert(type(a)=='table' and U.id(a.id) and not ids[a.id] and a.id~="main","invalid_id");ids[a.id]=true
        assert(text(a.label,64) and text(a.username,64) and text(a.password or "",256),"invalid_account")
        assert(a.operator=="campus" or a.operator=="telecom" or a.operator=="mobile" or a.operator=="unicom","invalid_operator")
        local password=a.password
        if not password or password=="" then password=previous[a.id] and previous[a.id].password or ""end
        if a.clear_password then password=""end
        local x={id=a.id,label=a.label,username=a.username,operator=a.operator,password=password}
        c.accounts[#c.accounts+1]=x;accounts[a.id]=x
    end
    previous={};for _,o in ipairs(old and old.outlets or {})do previous[o.id]=o end
    local identities,macs,radios={},{},{}
    for slot,o in ipairs(input.outlets)do
        assert(type(o)=='table' and U.id(o.id) and not ids[o.id] and o.id~="main","invalid_id");ids[o.id]=true
        assert(o.enabled=="0" or o.enabled=="1","invalid_enabled")
        assert(o.category=="computer" or o.category=="mobile","invalid_category")
        assert(text(o.account or "",16),"invalid_account")
        local m=o.mac
        if U.wireless(c) then
            -- 无线 STA 由射频驱动自带独立硬件 MAC，留空表示直接跟随真实硬件 MAC；有线切无线不继承旧虚拟 MAC。
            if m==nil then m=(old and U.wireless(old) and previous[o.id] and previous[o.id].mac) or "" end
            assert(type(m)=="string","invalid_mac")
            if m~="" then
                assert(mac(m),"invalid_mac");m=m:lower()
                assert(not macs[m],"duplicate_mac");macs[m]=true
            end
        else
            if not m or m=="" then m=previous[o.id] and previous[o.id].mac end
            if not m or m=="" then m="02:"..U.token():sub(1,10):gsub("(%x%x)","%1:"):sub(1,-2)end
            assert(mac(m),"invalid_mac");m=m:lower()
            assert(not macs[m],"duplicate_mac");macs[m]=true
        end
        local weight=tonumber(o.weight or (previous[o.id] and previous[o.id].weight) or 1);assert(weight and weight==math.floor(weight) and weight>=1 and weight<=100,"invalid_weight")
        local capacity={}
        for _,k in ipairs({'download_mbps','upload_mbps'})do
            local v=o[k]
            if v==nil then v=previous[o.id]and previous[o.id][k]or(k=='download_mbps'and 50 or 80)end
            v=tonumber(v)
            assert(v and v>=1 and v<=10000 and v==math.floor(v),'invalid_capacity')
            capacity[k]=v
        end
        local x={download_mbps=capacity.download_mbps,upload_mbps=capacity.upload_mbps,id=o.id,enabled=o.enabled,account=o.account or "",category=o.category,mac=m,weight=weight}
        if U.wireless(c) then wireless_fields(x,o,previous[o.id],radios) end
        if activation and x.enabled=="1" then
            local a=accounts[x.account]
            assert(a and a.username~="" and a.password~="" and a.operator~="","account_incomplete")
            local identity=a.username.."@"..a.operator..":"..x.category
            assert(not identities[identity],"duplicate_account_category");identities[identity]=true
        end
        c.outlets[#c.outlets+1]=x
    end
    if activation then local count=0;for _,o in ipairs(c.outlets)do if o.enabled=="1" then count=count+1 end end;assert(count>0,"no_outlets")end
    local pins=input.pins
    if pins==nil then pins=old and old.pins or {} end
    assert(#array(pins,'invalid_pin')<=64,'pin_limit')
    local outlets,seen,ports={},{},{}
    for _,o in ipairs(c.outlets) do outlets[o.id]=true end
    for i,p in ipairs(pins) do c.pins[i]=pin(p,ids,outlets,seen,ports) end
    return c
end
function M.sections(c)
    local sections={main={['.type']='global'}}
    local fallback=defaults(c.global)
    for k in pairs(M.defaults) do
        local v=c.global[k]
        if v==nil then v=fallback[k] end
        if type(v)~='table' then sections.main[k]=tostring(v)
        elseif #v>0 then sections.main[k]=U.copy(v) end
    end
    for _,kind in ipairs({'account','outlet','pin'}) do
        for _,item in ipairs(c[kind..'s'] or {}) do
            local s={['.type']=kind}
            for k,v in pairs(item) do if k~='id' then s[k]=tostring(v) end end
            sections[item.id]=s
        end
    end
    return sections
end
function M.public(c) return U.redact(c)end
function M.authentication(c,outlet)
    if not outlet then return nil end
    for _,a in ipairs(c.accounts)do if a.id==outlet.account then
        return {username=a.username,password=a.password,operator=a.operator,category=outlet.category}
    end end
end
return M
