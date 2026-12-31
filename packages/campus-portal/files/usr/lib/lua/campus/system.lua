-- 按当前模式和操作范围授权，回滚时也能访问刚刚撤下的无线接口。
local U=require("campus.util")
local P=require("campus.process")
local M={}
M.configs={"network","firewall","campus_portal"}
function M.call(bus,obj,method,args)
    local result,code=bus:call(obj,method,args or {})
    assert(code==nil or code==0, "rpc_failed_"..obj.."_"..method)
    return result or {}
end
function M.manages_wireless(ops)
    for _,op in ipairs(ops or {}) do if op.config=='wireless' then return true end end
    return false
end
local function configs(include_wifi)
    local list=U.copy(M.configs)
    if include_wifi then list[#list+1]='wireless' end
    return list
end
function M.session(bus,ops)
    local sid=M.call(bus,"session","create",{timeout=300}).ubus_rpc_session
    assert(sid,"session_failed")
    local permissions={}
    for _,config in ipairs(configs(M.manages_wireless(ops)))do
        permissions[#permissions+1]={config,"read"};permissions[#permissions+1]={config,"write"}
    end
    M.call(bus,"session","grant",{ubus_rpc_session=sid,scope="uci",objects=permissions})
    return sid
end
function M.uci(bus,sid,method,args)
    args=U.copy(args);args.ubus_rpc_session=sid
    return M.call(bus,"uci",method,args)
end
function M.snapshot(bus,sid,include_wifi)
    local t={files={}}
    for _,c in ipairs(M.configs)do
        local r = sid and M.uci(bus,sid,"get",{config=c}) or bus:call("uci","get",{config=c})
        t[c]=r and r.values or {}
    end
    if include_wifi or U.wireless(t.campus_portal.main or {}) then
        local r=sid and M.uci(bus,sid,'get',{config='wireless'}) or bus:call('uci','get',{config='wireless'})
        t.wireless=r and r.values or {}
    end
    return t
end
function M.parents(bus,snapshot)
    local fs=require('nixio.fs')
    local lan=snapshot.network.lan or {}
    local forbidden={lo=true}
    forbidden[lan.device or lan.ifname or 'lo']=true
    local upstream={wan=true}
    for _,zone in pairs(snapshot.firewall) do
        if zone['.type']=='zone' and zone.name=='wan' then
            for _,id in ipairs(type(zone.network)=='table' and zone.network or {zone.network}) do upstream[id]=true end
        end
    end
    for _,s in pairs(snapshot.network) do
        if s['.type']=='device' and forbidden[s.name] then
            for _,port in ipairs(type(s.ports)=='table' and s.ports or {s.ports}) do forbidden[port]=true end
        end
    end
    local parents={}
    for id,s in pairs(snapshot.network) do
        if (id:match('^wan') or upstream[id]) and s['.type']=='interface' then
            local link=bus:call('network.interface.'..id,'status',{}) or {}
            local dev=s.device or s.ifname or link.device or link.l3_device
            if type(dev)=='string' and not forbidden[dev] and dev:match('^[%w_.%-]+$')
                and not U.virtual_device(dev) and fs.access('/sys/class/net/'..dev) then parents[dev]=true end
        end
    end
    return parents
end

function M.offload(snapshot,doc)
    local details={}
    for _,s in pairs(snapshot.firewall) do
        if s['.type']=='defaults' then
            for _,k in ipairs({'flow_offloading','flow_offloading_hw'}) do
                if s[k]=='1' or s[k]=='true' or s[k]=='on' or s[k]=='yes' or s[k]==true or s[k]==1 then details[#details+1]=k end
            end
        end
    end
    for _,row in ipairs(doc.nftables) do
        if row.flowtable then details[#details+1]='flowtable/'..row.flowtable.name end
    end
    return details
end
function M.capabilities(bus,snapshot,target)
    local f=require('nixio.fs')
    snapshot=snapshot or M.snapshot(bus)
    local cap={parents=M.parents(bus,snapshot),missing={},backend='nftables'}
    local function need(ok,name) if not ok then cap.missing[#cap.missing+1]=name end end
    local function output(argv)
        local ok,r=P.ok(argv,'',4,nil,{out=524288})
        return ok and r.out or ''
    end
    local function version(v,a,b,c)
        local x,y,z=v:match('(%d+)%.(%d+)%.?(%d*)')
        if not x then return false end
        x,y,z=tonumber(x),tonumber(y),tonumber(z) or 0
        return x>a or x==a and (y>b or y==b and z>=c)
    end
    cap.kernel=(U.read('/proc/sys/kernel/osrelease',128) or ''):match('^([%w_.%-]+)') or ''
    cap.board=(bus:call('system','board',{}) or {}).board_name or ''
    cap.nft_version=output({'/usr/sbin/nft','-v'}):match('v([%d%.]+)') or ''
    need(version(cap.nft_version,1,1,1),'nftables >= 1.1.1')
    need(version(cap.kernel,6,6,0),'Linux >= 6.6')
    need(f.access('/sbin/fw4'),'fw4')
    need(U.decode(output({'/sbin/ip','-j','-4','rule','show'})),'ip-full')
    need(output({'/usr/bin/wget','--version'}):find('GNU Wget',1,true),'GNU Wget (bind-address)')
    local builtin=U.read('/lib/modules/'..cap.kernel..'/modules.builtin',524288) or ''
    local moddep=U.read('/lib/modules/'..cap.kernel..'/modules.dep',1048576) or ''
    local function has_mod_entry(text,k)
        if text=='' then return false end
        local alt=k:gsub('_','-')
        local f1,s1=k..'.ko','/'..k..'.ko'
        local f2,s2=alt..'.ko','/'..alt..'.ko'
        for line in text:gmatch('[^\n]+') do
            local head=line:match('^([^:%s]+)') or ''
            if head==f1 or head:sub(-#s1)==s1 or head==f2 or head:sub(-#s2)==s2 then
                return true
            end
        end
        return false
    end
    local function module(k)
        return not not (f.access('/sys/module/'..k)
            or f.access('/lib/modules/'..cap.kernel..'/'..k..'.ko')
            or has_mod_entry(builtin,k)
            or has_mod_entry(moddep,k))
    end
    cap.macvlan=module('macvlan')
    -- 有线时只读射频清单供 LuCI 切换，避免把其他无线密码存进预览快照。
    local radios=snapshot.wireless or (bus:call('uci','get',{config='wireless',type='wifi-device'}) or {}).values or {}
    cap.radios={}
    for id in pairs(U.radios) do
        if radios[id] and radios[id]['.type']=='wifi-device' then cap.radios[id]=true end
    end
    cap.wireless_reconnect=not not (f.access('/usr/sbin/iwpriv','x') and f.access('/usr/sbin/iwconfig','x'))
    if not U.wireless(target or (snapshot.campus_portal or {}).main or {}) then need(cap.macvlan,'macvlan') end
    cap.conntrack=not not (f.access('/usr/sbin/conntrack') or f.access('/sbin/conntrack'))
    cap.udp_pin_fast_failover=cap.conntrack and 'available' or 'degraded'
    -- fw4 换表时 Netlink 可能中断导出，最多再读三次，成功立即结束。
    local doc
    for attempt=0,3 do
        if attempt>0 then require('nixio').nanosleep(0,200000000) end
        doc=U.decode(output({'/usr/sbin/nft','-j','list','ruleset'}))
        if doc and type(doc.nftables)=='table' then break end
        doc=nil
    end
    need(doc,'nftables-json')
    doc=doc or {nftables={}}
    cap.offload_details=M.offload(snapshot,doc)
    cap.offload_conflict=#cap.offload_details>0
    cap.wed=not not f.access('/sys/module/mtk_wed')
    local cone={}
    for _,row in ipairs(doc.nftables) do
        local r=row.rule
        if r and r.table=='fw4' and r.family=='inet' then
            for _,expr in ipairs(r.expr or {}) do if expr.fullcone~=nil then cone[r.chain]=true end end
        end
    end
    cap.fullcone=not not (module('nft_fullcone') and cone.srcnat_cpwan and cone.dstnat_cpwan)
    cap.hnat=require('campus.hnat').status()
    local ts_raw=bus:call('uci','get',{config='tailscale',section='settings'}) or {}
    local ts_cfg=ts_raw.values or {}
    local ts_port=tonumber(ts_cfg.port)
    if not ts_port or ts_port<1 or ts_port>65535 then ts_port=41641 end
    local np_old=U.load('/etc/campus-portal/natpierce-pin.json')
    cap.services={
        tailscale={
            installed=not not (f.access('/usr/sbin/tailscaled') or f.access('/usr/bin/tailscaled')),
            enabled=ts_cfg.enabled=='1',
            port=ts_port,
            match_type='fwmark',
            match_value='0x00080000/0x00ff0000'
        },
        natpierce={
            installed=not not (np_old or f.access('/usr/share/natpierce/natpierce') or f.access('/sys/class/net/natpierce')),
            gid=(np_old and tonumber(np_old.gid)) or 6550
        },
        easytier={
            installed=not not (f.access('/usr/bin/easytier-core') or f.access('/usr/sbin/easytier-core')),
            gid=6551
        },
        zerotier={
            installed=not not (f.access('/usr/bin/zerotier-one') or f.access('/usr/sbin/zerotier-one'))
        }
    }
    cap.ready=#cap.missing==0 and not cap.offload_conflict
    return cap
end

function M.stage(bus,sid,operations,restoring)
    local touched={}
    for _,op in ipairs(operations)do if op.kind~="file" then
        local current=M.uci(bus,sid,"get",{config=op.config}).values[op.section]
        local existing=op.kind=="section" and U.clean(current) or (current and current[op.option])
        if not U.equal(existing,op.after) then
            touched[op.config]=true
            if op.kind=="section" then
                if current then M.uci(bus,sid,"delete",{config=op.config,section=op.section})end
                if op.after then
                    local values=U.copy(op.after);local typ=values[".type"];values[".type"]=nil
                    M.uci(bus,sid,"add",{config=op.config,name=op.section,type=typ,values=values})
                end
            elseif op.after==nil then M.uci(bus,sid,"delete",{config=op.config,section=op.section,option=op.option})
            else M.uci(bus,sid,"set",{config=op.config,section=op.section,values={[op.option]=op.after}})end
        end
    end end
    return touched
end
-- Stages changes in the browser's rpcd session. No commit or reload here.
local function write_native(bus, sid, op, target)
    if op.kind=='order' then
        M.uci(bus,sid,'order',{config=op.config,sections=target})
        return
    end
    local source = M.uci(bus, sid, "get", {config=op.config}).values[op.section]
    local args = {config=op.config, section=op.section}
    if op.kind == "field" then
        if source and U.equal(source[op.option], target) then return end
        if target == nil then
            args.option = op.option
            M.uci(bus, sid, "delete", args)
        else
            args.values = {[op.option]=target}
            M.uci(bus, sid, "set", args)
        end
        return
    end
    if U.equal(U.clean(source), target) then return end
    if source and (not target or source[".type"] ~= target[".type"]) then
        M.uci(bus, sid, "delete", args)
        source = nil
    end
    if not target then return end
    local values = U.copy(target)
    local typ = values[".type"]
    values[".type"] = nil
    if not source then
        M.uci(bus, sid, "add", {config=op.config, name=op.section, type=typ, values=values})
        return
    end
    for option in pairs(U.clean(source)) do
        if option ~= ".type" and values[option] == nil then
            M.uci(bus, sid, "delete", {config=op.config, section=op.section, option=option})
        end
    end
    args.values = {}
    for option, value in pairs(values) do
        if not U.equal(source[option], value) then args.values[option] = value end
    end
    if next(args.values) then M.uci(bus, sid, "set", args) end
end

function M.stage_native(bus, sid, operations)
    local started = 0
    local ok, err = pcall(function()
        for i, op in ipairs(operations) do
            local config = M.uci(bus, sid, "get", {config=op.config}).values
            local section = config[op.section]
            local current
            if op.kind=='order' then
                current={}
                for id,v in pairs(config) do if v['.type']=='outlet' then current[#current+1]=id end end
                table.sort(current,function(a,b) return config[a]['.index']<config[b]['.index'] end)
            elseif op.kind == "field" then current = section and section[op.option]
            else current = U.clean(section) end
            assert(U.equal(current, op.current), "preview_stale")
            started = i
            write_native(bus, sid, op, op.after)
        end
    end)
    if ok then return end
    local restored = true
    for i = started, 1, -1 do
        local op = operations[i]
        if not pcall(write_native, bus, sid, op, op.current) then restored = false end
    end
    if not restored then error("stage_restore_failed", 0) end
    error(err, 0)
end
function M.runtime(operations,rollback)
    for _,op in ipairs(operations)do assert(op.kind~="file","unsupported_runtime_operation")end
end
-- 读已生效的配置，不能按 LuCI 草稿选射频。切换模式时旧 STA 仍可能持有租约。
function M.release_wireless(bus,cfg)
    cfg=cfg or require('campus.config').load(bus)
    if not U.wireless(cfg) or cfg.global.enabled~='1' then return end
    local sections=(bus:call('uci','get',{config='wireless',type='wifi-iface'}) or {}).values or {}
    local wifi=require('campus.wifi')
    local results={}
    for _,o in ipairs(cfg.outlets) do
        local name='cp_'..o.id
        local w=sections[name]
        local radio=U.radios[o.radio]
        if o.enabled=='1' and radio and w and w.campus_portal_owner=='campus-portal'
            and w.mode=='sta' and w.disabled~='1' and w.device==o.radio and w.network==name then
            local live=bus:call('network.interface.'..name,'status',{}) or {}
            if (live.l3_device or live.device)==radio.sta then
                results[radio.sta]=wifi.release_dhcp(radio.sta)
            end
        end
    end
    return results
end
function M.reload(bus,wireless)
    -- netifd 重读配置也可能先拆 STA，必须在两个 reload 之前完成退租。
    if wireless then M.release_wireless(bus) end
    M.call(bus,"network","reload",{})
    if wireless then assert(P.ok({"/sbin/wifi","reload"},"",20),"wireless_reload_failed") end
    assert(P.ok({"/etc/init.d/firewall","reload"},"",10),"firewall_reload_failed")
end
return M
