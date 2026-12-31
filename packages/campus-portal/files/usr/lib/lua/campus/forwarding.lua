-- 只管理自己的 nft 表和路由。标记只写高字节，保留硬件队列和隧道旁路位。
local U=require('campus.util')
local P=require('campus.process')
local C=require('campus.config')
local M={}
local STATE='/var/run/campus-portal/forwarding.json'
local TABLE='campus_portal'
local OWNER='campus-portal:native:v2.1'
local MASK='0xff000000'
local KEEP='0x00ffffff'
local Policy=require('campus.policy')
local deadline
local load_state
local mark=U.mark
local function device(s)return type(s)=='string'and #s<=32 and s:match('^[%w_.%-]+$')end
-- 排除常见隧道与容器虚拟接口，避免把 VPN 默认出口误判为物理校园网父口。
local function is_tunnel(dev)
    return dev:match('^tailscale') or dev:match('^easytier') or dev:match('^natpierce') or dev:match('^wg')
        or dev:match('^tun') or dev:match('^tap') or dev:match('^utun') or dev:match('^zt')
        or dev:match('^docker') or dev:match('^veth')
end
local function quote(s)return '"'..s..'"'end
local function run(argv,input)
    local remaining=deadline and deadline-U.now()or 4
    assert(remaining>0,'forwarding_timeout')
    local ok,r=P.ok(argv,input or'',math.min(4,remaining),nil,{out=524288,err=8192,input=131072})
    return ok,r
end
local function nft(args,input)
    local argv={'/usr/sbin/nft'};for _,v in ipairs(args)do argv[#argv+1]=v end
    return run(argv,input)
end
local function read_table(name)
    local ok,r=nft({'-j','list','table','inet',name or TABLE})
    if not ok and r.reason=='exited'and(r.err or''):find('No such file or directory',1,true)then return nil end
    assert(ok,'forwarding_read_failed')
    return assert(U.decode(r.out),'forwarding_read_failed')
end
local function canonical(v)
    if type(v)~='table'then return type(v)..':'..tostring(v)end
    local keys={};for k in pairs(v)do keys[#keys+1]=k end;table.sort(keys,function(a,b)return tostring(a)<tostring(b)end)
    local s={};for _,k in ipairs(keys)do s[#s+1]=tostring(k)..'='..canonical(v[k])end;return '{'..table.concat(s,',')..'}'
end
local function sort_items(list)
    local order={}
    for _,v in ipairs(list) do order[v]=canonical(v) end
    table.sort(list,function(a,b)return order[a]<order[b]end)
end
local function clean(v)
    if type(v)~='table'then return v end
    local t={};for k,x in pairs(v)do
        if k~='handle'and k~='index'and k~='position'then
            local cv=clean(x)
            -- Ignore only volatile fields on anonymous counters. Preserve
            -- the expression itself, its order and any named reference.
            if k=='counter' and type(cv)=='table' then cv.packets=nil;cv.bytes=nil end
            if k=='set' and type(cv)=='table' and #cv>1 then sort_items(cv) end
            t[k]=cv
        end
    end
    return t
end
-- nft's echo describes the compiled rules sent to the kernel. Compare those
-- expressions with an independent dump, not comments or cached membership.
local function objects(doc)
    assert(doc and type(doc.nftables)=='table','forwarding_read_failed')
    local result,counts={},{}
    for _,entry in ipairs(doc and doc.nftables or{})do
        entry=entry.add or entry.create or entry
        for kind,obj in pairs(entry)do if kind=='table'or kind=='chain'or kind=='set'or kind=='map'or kind=='vmap'or kind=='rule'then
            local value=clean(obj)
            if kind=='set' and value.name:match('^affinity%d+$') then value.elem=nil end
            local key=kind..':'..(value.name or value.chain or'')
            if kind=='rule'then counts[key]=(counts[key]or 0)+1;key=key..':'..counts[key]end
            assert(not result[key],'forwarding_duplicate_object')
            result[key]=value
        elseif kind~='metainfo' and kind~='element' then
            error('forwarding_ownership_conflict')
        end end
    end
    -- nft echo emits set elements as separate notifications; list embeds them.
    for _,entry in ipairs(doc and doc.nftables or{})do
        local obj=(entry.add or entry.create or entry).element
        if obj then local set=result['set:'..obj.name] or result['map:'..obj.name] or result['vmap:'..obj.name]
            assert(set and type(obj.elem)=='table','forwarding_ownership_conflict')
            if not obj.name:match('^affinity%d+$')then
                set.elem=set.elem or{}
                for _,v in ipairs(obj.elem.set or obj.elem or{})do set.elem[#set.elem+1]=clean(v)end
            end
        end
    end
    for key,obj in pairs(result) do
        if (key:match('^set:') or key:match('map:')) and obj.elem then
            sort_items(obj.elem)
        end
    end
    return result
end
M.objects=objects
local function assert_owned(doc,state)
    if doc then assert(state.kernel and U.equal(objects(doc),state.kernel),'forwarding_ownership_conflict')end
end
-- Accept only expressions proven to preserve our high byte. A plain
-- assignment of a small value also clears the high byte and must fail.
local function preserves(expr,kind)
    if type(expr)~='table' then return false end
    if expr[kind] then return expr[kind].key=='mark' end
    for _,op in ipairs({'&','|','^'})do
        local pair=expr[op]
        if type(pair)=='table' then
            -- nft JSON 的掩码可能是数字或十六进制字符串，拒绝无法证明安全的表达式。
            local n=pair[2]
            if type(n)=='string' and n:match('^0[xX]%x+$') then n=tonumber(n:sub(3),16) end
            if type(n)~='number' then return false end
            if n<0 or n>4294967295 or n~=math.floor(n) then return false end
            local high=math.floor(n/16777216)
            return high==(op=='&' and 255 or 0) and preserves(pair[1],kind)
        end
    end
    return false
end
local function foreign_marks()
    local ok,r=nft({'-j','list','ruleset'});assert(ok,'forwarding_read_failed')
    local doc=assert(U.decode(r.out),'forwarding_read_failed')
    for _,entry in ipairs(doc.nftables or{})do
        local rule=entry.rule
        if rule and not(rule.family=='inet'and rule.table==TABLE)then
            for _,expr in ipairs(rule.expr or{})do
                local key=expr.mangle and expr.mangle.key
                for _,kind in ipairs({'meta','ct'})do
                    if key and key[kind] and key[kind].key=='mark' then
                        assert(preserves(expr.mangle.value,kind),'forwarding_mark_conflict')
                    end
                end
            end
        end
    end
end
-- 只把当前模式实际管理的接口放入 WAN 集合，无线不包含物理父口。
local function wan_devices(cfg)
    local list={}
    if not U.wireless(cfg) then
        assert(device(cfg.global.parent),'invalid_parent')
        list[1]=cfg.global.parent
    end
    for slot,o in ipairs(cfg.outlets) do
        if o.enabled=='1' then
            local name=U.outlet_device(cfg,slot,o)
            assert(device(name),'forwarding_invalid_config')
            list[#list+1]=name
        end
    end
    return list
end
local function context()
    local bus=assert(require('ubus').connect(nil,1),'forwarding_ubus_failed')
    local ok,result=pcall(function()
        local cfg=C.load(bus);cfg=C.validate(cfg,cfg,true)
        assert(cfg.global.enabled=='1','forwarding_disabled')
        local raw=bus:call('uci','get',{config='firewall',section='cp_forward'}) or {}
        local zone=(raw.values or {}).src
        local lan=bus:call('network.interface.lan','status',{})or{}
        local lan_device=lan.l3_device or lan.device
        if not device(lan_device) then
            local network=bus:call('uci','get',{config='network',section='lan'}) or {}
            local values=network.values or {}
            lan_device=values.device or values.ifname
        end
        assert(device(lan_device),'forwarding_lan_missing')
        local c={cfg=cfg,boot_id=U.boot(),controls={},zone=zone,lan=lan_device,outlets={},local4={},shadow_wans={}}
        local upstream={}
        for _,dev in ipairs(wan_devices(cfg)) do upstream[dev]=true end
        c.ingress={lan_device}
        c.ingress_zone={[lan_device]=zone}
        -- Additional netifd networks explicitly assigned to the forwarding
        -- source zone participate only if fw4 also dispatches them there.
        local zones=bus:call('uci','get',{config='firewall',type='zone'}) or {}
        local seenDev={[lan_device]=true}
        for _,z in pairs(zones.values or {}) do
            if z.name==zone then
                for _,id in ipairs(type(z.network)=='table' and z.network or {z.network}) do
                    if id~='lan' then
                        local st=bus:call('network.interface.'..id,'status',{}) or {}
                        local name=st.l3_device or st.device
                        if st.up and device(name) and not seenDev[name] and not upstream[name] then
                            c.ingress[#c.ingress+1]=name;seenDev[name]=true;c.ingress_zone[name]=zone
                        end
                    end
                end
            end
        end
        -- 将已在 firewall 中显式授权转发到 cpwan 的隧道区设备（如 tailscale_ui/easytier_ui）纳入受管入口，
        -- 使路由器作为 Exit Node 经校园网多拨访问外网时也能正常打标与通过 forward 保护链。
        local fwds=bus:call('uci','get',{config='firewall',type='forwarding'}) or {}
        local extraZones={}
        for _,fwd in pairs(fwds.values or {}) do
            if fwd.dest=='cpwan' and fwd.enabled~='0' and type(fwd.src)=='string' and fwd.src~='' and fwd.src~=zone then
                extraZones[fwd.src]=true
            end
        end
        for _,z in pairs(zones.values or {}) do
            if extraZones[z.name] then
                for _,dev in ipairs(type(z.device)=='table' and z.device or (z.device and {z.device} or {})) do
                    if device(dev) and U.ifindex(dev)>0 and not seenDev[dev] and not upstream[dev] then
                        c.ingress[#c.ingress+1]=dev;seenDev[dev]=true;c.ingress_zone[dev]=z.name
                    end
                end
            end
        end
        table.sort(c.ingress)
        for _,a in ipairs(lan['ipv4-address']or{})do if U.ip(a.address)then c.local4[#c.local4+1]=U.subnet(a.address,a.mask or 32)end end
        -- Preserve connected internal routes, excluding the physical campus WAN
        -- and its MACVLANs. In wireless mode, if a plugged-in physical WAN port
        -- still owns a default route in table main, include it in shadow_wans so
        -- fib daddr oifname @wan_candidates and output rules redirect traffic to
        -- the authenticated wireless outlets instead of blackholing on WAN.
        do
            local family='-4'
            local success,r=run({'/sbin/ip',family,'-j','route','show','table','main'})
            assert(success,'forwarding_route_read_failed')
            local routes=assert(U.decode(r.out),'forwarding_route_read_failed')
            if U.wireless(cfg) then
                local seenShadow={}
                for _,route in ipairs(routes) do
                    local d=route.dev
                    if route.dst=='default' and device(d) and not upstream[d] and not seenDev[d] and not is_tunnel(d) and not seenShadow[d] then
                        seenShadow[d]=true
                        upstream[d]=true
                        c.shadow_wans[#c.shadow_wans+1]=d
                    end
                end
                table.sort(c.shadow_wans)
            end
            for _,route in ipairs(routes)do
                if route.dst and route.dst~='default'and route.dev and not upstream[route.dev] and route.scope=='link'then
                    if U.cidr(route.dst) then c.local4[#c.local4+1]=route.dst end
                end
            end
        end
        for slot,o in ipairs(cfg.outlets)do if o.enabled=='1'then
            assert(slot<=10 and U.id(o.id),'forwarding_invalid_config')
            local name='cp_'..o.id
            local s=bus:call('network.interface.'..name,'status',{})or{}
            local ip,mask,gateway,reason=U.link_address(s,U.outlet_device(cfg,slot,o))
            local dev=s.l3_device or s.device
            local idx=U.ifindex(U.outlet_device(cfg,slot,o))
            c.outlets[name]={ifindex=idx,id=o.id,slot=slot,weight=o.weight,device=dev,ip=ip,mask=mask,gateway=gateway,up=s.up,valid=not reason,ssid=o.ssid,bssid=o.bssid,mac=o.mac,account=o.account,category=o.category,parent=cfg.global.parent}
            for _,account in ipairs(cfg.accounts or{})do if account.id==o.account then c.outlets[name].username=account.username;c.outlets[name].operator=account.operator end end
        end end
        local wireless=U.wireless(cfg)
        local seen,seenMac={},{}
        for _,o in pairs(c.outlets) do
            local dev=U.outlet_device(cfg,o.slot)
            local root='/sys/class/net/'..dev..'/'
            local raw_mac=(U.read(root..'address',64) or ''):match('^[%x:]+')
            local actual=raw_mac and raw_mac:lower() or nil
            -- 有线严格比对配置 MAC；无线默认跟随射频真实单播 MAC，仅在显式配置非空 mac 时做比对。
            local configured=o.mac or ''
            local mac_ok=U.mac(actual) and ((wireless and configured=='') or actual==configured)
            if wireless and U.mac(actual) then o.mac=actual end
            o.valid=o.valid and o.ifindex>0
                and mac_ok and (U.read(root..'carrier',8) or ''):sub(1,1)=='1'
            if o.valid then
                if seen[o.ip] then o.valid=false;seen[o.ip].valid=false end
                seen[o.ip]=o
                -- 两路无线出口实际硬件 MAC 重复时拦截准入。
                if seenMac[o.mac] then o.valid=false;seenMac[o.mac].valid=false end
                seenMac[o.mac]=o
            end
        end
        c.portal_hosts={}
        for _,url in ipairs({cfg.global.portal,cfg.global.portal_status_url}) do
            local host=url:match('^https?://([^:/]+)')
            if not U.ip(host) and not c.portal_hosts[host] then
                local addresses={}
                for _,row in ipairs(require('nixio').getaddrinfo(host,'inet') or {}) do
                    if U.ip(row.address) then addresses[#addresses+1]=row.address end
                end
                table.sort(addresses)
                c.portal_hosts[host]=addresses
            end
        end
        table.sort(c.local4)
        return c
    end)
    bus:close();assert(ok,result);return result
end
local function binding(o)
    return{slot=o.slot,id=o.id,ip=o.ip,mask=o.mask,gateway=o.gateway,device=o.device,ssid=o.ssid,bssid=o.bssid,mac=o.mac,account=o.account,category=o.category,parent=o.parent,username=o.username,operator=o.operator}
end
local function members(state,c)
    local list={}
    for name,item in pairs(state.members or{})do
        local o=c.outlets[name]
        -- Revalidate all identities before rendering.
        assert(o and o.up and o.device==item.device and o.ip==item.ip and U.equal(item.identity,binding(o)),'forwarding_identity_changed')
        assert(type(item.mark_id)=='number'and item.mark_id>=1 and item.mark_id<=255,'forwarding_mark_missing')
        local x=U.copy(item);x.operator=o.operator;x.slot=o.slot;x.id=o.id;x.weight=o.weight;list[#list+1]=x
    end
    table.sort(list,function(a,b)return a.slot<b.slot end)
    return list
end
local function setline(name,kind,values)
    local t={};local seen={};for _,v in ipairs(values)do if not seen[v]then t[#t+1]=v;seen[v]=true end end
    return 'add set inet '..TABLE..' '..name..' { type '..kind..'; '..(#t>0 and'elements = { '..table.concat(t,', ')..' }; 'or'')..'}'
end
local hooks={
    {'prerouting','filter','prerouting',-145},{'output','route','output',-145},
    {'inbound_stamp','filter','forward',-10},{'input_stamp','filter','input',-10},
    {'forward','filter','forward',-5},{'postrouting_guard','filter','postrouting',90}
}
local function predicate(p)
    local k,v=p.match_type,p.match_value
    if k=='fwmark' then
        local a,b=v:match('^([^/]+)/(.+)$')
        return 'meta mark & '..b..' == '..a
    elseif k=='skgid' or k=='skuid' then return 'meta '..k..' '..v
    elseif k=='udp_sport' then return 'udp sport '..v
    elseif k=='src_ip' then return 'ip saddr '..v
    elseif k=='dst_cidr' then return 'ip daddr '..v
    elseif k=='dst_port' then return (v:gsub(':',' dport ')) end
    error('invalid_pin_match')
end

function M.render(c,state,existing)
    local list=members(state,c)
    local s,pins=Policy.build(c,list,state.runtime)
    state.runtime=s
    local g=c.cfg.global
    local lines={}
    local function add(verb,kind,tail)
        lines[#lines+1]=verb..' '..kind..' inet '..TABLE..' '..(tail or '')
    end
    if existing then add('delete','table') end
    add('create','table','{ comment '..quote(OWNER)..'; }')
    for _,h in ipairs(hooks) do
        add('add','chain',h[1]..' { type '..h[2]..' hook '..h[3]..' priority '..h[4]..'; policy accept; }')
    end
    for _,name in ipairs({'restore_active','assign_lan','assign_output','output_guard_chain'}) do add('add','chain',name) end
    local function rule(name,expr) add('add','rule',name..' '..expr) end
    local wan,wanSeen,live,ingress,bound={},{},{},{},{}
    for _,dev in ipairs(wan_devices(c.cfg)) do
        if not wanSeen[dev] then wanSeen[dev]=true;wan[#wan+1]=quote(dev) end
    end
    for _,dev in ipairs(c.shadow_wans or {}) do
        assert(device(dev),'forwarding_invalid_config')
        if not wanSeen[dev] then wanSeen[dev]=true;wan[#wan+1]=quote(dev) end
    end
    for _,dev in ipairs(c.ingress or {c.lan}) do assert(device(dev));ingress[#ingress+1]=quote(dev) end
    for _,o in ipairs(c.controls or {}) do bound[#bound+1]=o.ip end
    local bySlot={}
    for _,o in ipairs(list) do
        live[#live+1]=quote(o.device)
        bySlot[o.slot]=o
        add('add','chain','mark_m'..o.mark_id)
        add('add','chain','ct_stamp_m'..o.mark_id)
    end
    local function set(name,kind,values)
        lines[#lines+1]=setline(name,kind,values)
    end
    set('managed_ingress','ifname',ingress)
    -- nft 1.1.1 types FIB oifname as string and meta oifname as ifname.
    -- Both sets are generated from exactly the same list in one batch.
    lines[#lines+1]=setline('wan_candidates','ifname',wan):gsub('type ifname','typeof fib daddr oifname')
    set('wan_devices','ifname',wan)
    set('live','ifname',live)
    set('control_bound','ipv4_addr',bound)
    set('local4','ipv4_addr; flags interval; auto-merge',c.local4)
    set('vpn_only_dst4','ipv4_addr; flags interval; auto-merge',g.vpn_only_dst4)
    local ct='ct mark & '..MASK
    local meta='meta mark & '..MASK
    local reject='reject with icmp type net-unreachable'
    local invalid={}
    for _,o in ipairs(list) do
        local v=mark(o.mark_id)
        local save='ct mark set (ct mark & '..KEEP..') | '..v
        local restore='meta mark set (meta mark & '..KEEP..') | '..v
        rule('mark_m'..o.mark_id,restore..' '..save..' return')
        rule('ct_stamp_m'..o.mark_id,save..' return')
        rule('restore_active',ct..' == '..v..' '..restore..' return')
        rule('output_guard_chain',ct..' == '..v..' '..meta..' == '..v..' return')
        invalid[v]=true
    end
    rule('output_guard_chain',reject)
    if #list>0 then
        local function map(name,entries)
            local values={}
            for i,slot in ipairs(entries) do
                values[i]=(i-1)..' : jump mark_m'..bySlot[slot].mark_id
            end
            add('add','map',name..' { typeof numgen inc mod 256 : verdict; elements = { '..table.concat(values,', ')..' }; }')
        end
        map('buckets',s.active)
        local rr=Policy.round(list)
        if g.tcp_mode=='round_robin' then map('tcp_rr',rr) end
        for _,scope in ipairs({'lan','output'}) do
            local name='assign_'..scope
            for _,p in ipairs(pins) do
                if p.enabled=='1' and p.scope==scope then
                    rule(name,ct..' == 0 '..predicate(p)..' jump mark_m'..p.active.mark_id)
                end
            end
            rule(name,ct..' != 0 return')
            local hash=' mod 256 seed '..U.hex(s.seed)..' vmap @buckets'
            local pair='jhash ip saddr . ip daddr'..hash
            rule(name,'meta l4proto tcp '..(g.tcp_mode=='pcc' and pair or 'numgen inc mod '..#rr..' vmap @tcp_rr'))
            rule(name,'meta l4proto udp jhash '..(scope=='lan' and 'ip saddr . ' or '')..'udp sport'..hash)
            rule(name,'meta l4proto != { tcp, udp } '..pair)
        end
    end
    rule('prerouting','meta nfproto != ipv4 return')
    rule('prerouting','iifname != @managed_ingress return')
    rule('prerouting',ct..' != 0 jump restore_active')
    rule('prerouting',ct..' != 0 return')
    rule('prerouting','ct state != new return')
    rule('prerouting','fib daddr type != unicast return')
    rule('prerouting','ip daddr @local4 return')
    rule('prerouting','ip daddr @vpn_only_dst4 return')
    rule('prerouting',meta..' == 0 fib daddr oifname @wan_candidates jump assign_lan')

    for _,p in ipairs(pins) do
        if p.enabled=='1' and p.scope=='output' and p.inbound_udp_port~='' then
            local allowed=p.active and ('iifname != '..quote(p.active.device)..' ') or ''
            rule('input_stamp','meta nfproto ipv4 iifname @wan_devices '..allowed..'udp dport '..p.inbound_udp_port..' drop')
        end
    end
    for _,chain in ipairs({'inbound_stamp','input_stamp'}) do
        local match=chain=='inbound_stamp' and 'ct status dnat oifname @managed_ingress ' or ''
        for _,o in ipairs(list) do
            rule(chain,'meta nfproto ipv4 ct state new ct direction original '..match..ct..
                ' == 0 iifname '..quote(o.device)..(chain=='inbound_stamp' and ' counter' or '')..' jump ct_stamp_m'..o.mark_id)
        end
    end

    -- Explicit control exceptions, repeated after the OUTPUT route lookup.
    -- The source alone never confers general Internet access.
    local function control(chain)
        local localOnly=chain=='postrouting_guard' and 'meta iif 0 ' or ''
        -- 获取首个租约之前还没有控制路由，DHCP 也必须能通过保护链。
        rule(chain,localOnly..'oifname @wan_devices udp sport 68 udp dport 67 return')
        rule(chain,'ct state related meta l4proto icmp return')
        local targets,seen={},{}
        for _,host in ipairs({g.ping_host,g.ping_fallback,g.ping_extra}) do
            if U.ip(host) and not seen[host] then targets[#targets+1]=host;seen[host]=true end
        end
        for _,o in ipairs(c.controls or {}) do
            assert(U.ip(o.ip) and o.device==U.outlet_device(c.cfg,o.slot))
            local source=localOnly..ct..' == 0 ip saddr @control_bound ip saddr '..o.ip..' '
            local prefix=source..'oifname '..quote(o.device)..' '
            -- A missing source route must never convert a failed probe into a
            -- successful one through another WAN's ordinary allocator.
            rule(chain,source..'oifname != '..quote(o.device)..' drop')
            rule(chain,prefix..'ip daddr { '..table.concat(targets,', ')..' } udp dport 53 return')
            rule(chain,prefix..'ip daddr '..(g.tcp_probe_host~='' and g.tcp_probe_host or '110.242.68.66')..' tcp dport 443 return')
            for _,url in ipairs({g.portal,g.portal_status_url}) do
                local scheme,host,port=url:match('^(https?)://([^:/]+):?(%d*)/')
                port=tonumber(port) or (scheme=='https' and 443 or 80)
                local addresses=U.ip(host) and {host} or (c.portal_hosts or {})[host] or {}
                for _,ip in ipairs(addresses) do
                    rule(chain,prefix..'ip daddr '..ip..' tcp dport '..port..' return')
                end
            end
        end
    end
    rule('output','oifname != @wan_devices return')
    rule('output','meta nfproto != ipv4 return')
    rule('output','ip daddr @vpn_only_dst4 '..reject)
    control('output')
    rule('output','fib daddr type != unicast return')
    rule('output','ip daddr @local4 return')
    rule('output',ct..' != 0 jump restore_active')
    rule('output',ct..' == 0 '..meta..' == 0 ct state new jump assign_output')
    rule('output','jump output_guard_chain')

    rule('forward','meta nfproto ipv4 iifname @wan_devices iifname != @live ct state new ct status dnat drop')
    rule('forward','oifname != @wan_devices return')
    rule('forward','meta nfproto ipv6 reject with icmpv6 type no-route')
    rule('forward','ip daddr @vpn_only_dst4 '..reject)
    rule('forward','iifname != @managed_ingress reject with icmp type admin-prohibited')
    rule('postrouting_guard','oifname != @wan_devices return')
    rule('postrouting_guard','meta nfproto != ipv4 drop')
    rule('postrouting_guard','ip daddr @vpn_only_dst4 drop')
    control('postrouting_guard')
    for _,o in ipairs(list) do
        local v=mark(o.mark_id)
        local match=ct..' == '..v..' '..meta..' == '..v..' oifname '..quote(o.device)..' return'
        rule('forward',match)
        rule('postrouting_guard',match)
    end
    local stale={}
    for id=1,state.used or 0 do if not invalid[mark(id)] then stale[#stale+1]=mark(id) end end
    if #stale>0 then rule('forward',ct..' { '..table.concat(stale,', ')..' } meta l4proto tcp reject with tcp reset') end
    rule('forward',reject)
    rule('postrouting_guard','counter drop')
    return table.concat(lines,'\n')..'\n'
end
local function renamed(snapshot,old,new)
    local result={}
    for key,value in pairs(snapshot)do
        local v=U.copy(value)
        if v.table==old then v.table=new end
        if key=='table:'..old then key='table:'..new;v.name=new end
        result[key]=v
    end
    return result
end
local function discard_stage(state,index,expected)
    local stage=state.stages[index];local doc=read_table(stage.name)
    if doc then
        assert(U.equal(objects(doc),expected or stage.kernel),'forwarding_compile_ownership_conflict')
        assert(nft({'delete','table','inet',stage.name}),'forwarding_compile_cleanup_failed')
        assert(not read_table(stage.name),'forwarding_compile_cleanup_failed')
    end
    table.remove(state.stages,index);U.write(STATE,state)
end
local function stage_compile(template,state)
    local name=TABLE..'_compile_'..U.token():sub(1,12)
    state.stages=state.stages or{}
    state.stages[#state.stages+1]={name=name,script=template}
    -- A durable intent precedes creation. A killed compiler is recovered by
    -- independently compiling this same script and comparing its full schema.
    U.write(STATE,state)
    local script=template:gsub('inet '..TABLE..'_compile ', 'inet '..name..' ')
    local ok,r=nft({'-j','-e','-f','-'},script);assert(ok,'forwarding_compile_failed')
    local expected=objects(assert(U.decode(r.out),'forwarding_echo_missing'))
    local actual=objects(assert(read_table(name),'forwarding_compile_failed'))
    local count=0;for key in pairs(expected)do if key:match('^rule:')then count=count+1 end end
    assert(count>0 and U.equal(expected,actual),'forwarding_compile_verify_failed')
    state.stages[#state.stages].kernel=actual;U.write(STATE,state)
    -- Older interrupted compilers with this exact script have the same complete
    -- unhooked schema. Unknown modifications are preserved and reported.
    for i=#state.stages,1,-1 do local stage=state.stages[i]
        if stage.script==template then discard_stage(state,i,renamed(actual,name,stage.name))end
    end
    return renamed(actual,name,TABLE)
end
local function compile(state,c)
    local template=M.render(c,state,false):gsub('inet '..TABLE..' ', 'inet '..TABLE..'_compile ')
    template=template:gsub('(add chain inet '..TABLE..'_compile [%w_]+) {[^\n]*}', '%1 { }')
    local durable=load_state()
    local expected=stage_compile(template,durable)
    for _,h in ipairs(hooks) do
        local chain=expected['chain:'..h[1]]
        chain.type=h[2];chain.hook=h[3];chain.prio=h[4];chain.policy='accept'
    end
    return expected
end
local function locked(fn,budget)
    deadline=U.now()+(budget or 23)
    local lock=assert(require('nixio').open('/var/run/campus-portal/forwarding.lock','a','600'))
    while not lock:lock('tlock')do
        if U.now()>=deadline then lock:close();error('forwarding_lock_timeout')end
        require('nixio').nanosleep(0,50000000)
    end
    local ok,result=pcall(fn);lock:close();deadline=nil;assert(ok,result);return result
end
load_state=function()
    local state=U.load(STATE)or{members={},shares={}}
    if state.pending then
        local current=M.read();local actual=current and objects(current)
        -- 接纳已生效的 pending 时会保留其 need_hnat_flush 意图，交由下一次提交或清理补刷 HNAT。
        if U.equal(actual,state.pending.kernel)then state=state.pending
        else assert(U.equal(actual,state.kernel),'forwarding_ownership_conflict')end
        state.pending=nil
        U.write(STATE,state)
    end
    while state.stages and #state.stages>0 do
        local stage=state.stages[1]
        if stage.kernel or not read_table(stage.name)then discard_stage(state,1)
        else stage_compile(stage.script,state)end
    end
    return state
end
local function contains(value,wanted)
    if value==wanted then return true end
    if type(value)=='table'then for _,v in pairs(value)do if contains(v,wanted)then return true end end end
    return false
end
local function fw4(c,o,doc)
    doc=doc or assert(read_table('fw4'),'forwarding_fw4_read_failed')
    local rules={};for _,entry in ipairs(doc.nftables or{})do if entry.rule then local x=entry.rule;rules[x.chain]=rules[x.chain]or{};rules[x.chain][#rules[x.chain]+1]=x.expr end end
    local function edge(chain,target,dev)
        for _,expr in ipairs(rules[chain]or{})do
            if contains(expr,target)and(not dev or contains(expr,dev))then return true end
        end
        return false
    end
    local zone=c.zone
    assert(type(zone)=='string'and zone:match('^[%w_]+$'),'forwarding_zone_missing')
    -- Match the actual fw4 dispatch, accept-to-device, and masquerade paths.
    local dispatch,allowed=true,edge('forward_'..zone,'accept_to_cpwan')
    for _,dev in ipairs(c.ingress or {c.lan}) do
        local iz=(c.ingress_zone and c.ingress_zone[dev]) or zone
        dispatch=dispatch and edge('forward','forward_'..iz,dev)
        allowed=allowed and edge('forward_'..iz,'accept_to_cpwan')
    end
    local accepted=false;for _,expr in ipairs(rules.accept_to_cpwan or{})do if contains(expr,o.device)and contains(expr,'oifname')then for _,e in ipairs(expr)do if e.accept~=nil then accepted=true end end end end
    local snat=edge('srcnat','srcnat_cpwan',o.device)
    local function action(chain,key)
        for _,expr in ipairs(rules[chain]or{})do for _,e in ipairs(expr)do if e[key]~=nil then return true end end end
        return false
    end
    local nat=action('srcnat_cpwan','masquerade') or (action('srcnat_cpwan','fullcone') and
        edge('dstnat','dstnat_cpwan',o.device) and action('dstnat_cpwan','fullcone'))
    assert(dispatch and allowed and accepted and snat and nat,'forwarding_fw4_path_missing')
    return true
end
M.read=read_table
M.context=context
M.binding=binding
M.foreign_marks=foreign_marks
M.fw4=fw4
M.locked=locked
M.load=load_state
M.owned=assert_owned
M.nft=nft
M.path=STATE
M.compile=compile
function M.cleanup() return require('campus.commit').cleanup() end
function M.initialize() return require('campus.commit').initialize() end
return M
