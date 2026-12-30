-- 两种模式共用 DHCP 接口和防火墙区域，底层设备分别由 netifd 和 mtwifi 管理。
local U=require("campus.util")
local M={}
-- An operation owns either one whole named section or one explicitly previewed field.
function M.current(op,snapshot)
    if op.kind=="file" then return snapshot.files and snapshot.files[op.path]end
    local s=snapshot[op.config] and snapshot[op.config][op.section]
    if op.kind=="field" then return s and U.copy(s[op.option])end
    local current=U.clean(s)
    return current
end
function M.desired(cfg,snapshot,caps)
    assert(not caps.offload_conflict,'offload_conflict')
    assert(caps.ready,"dependencies_missing")
    local wireless=U.wireless(cfg)
    local desired,shared={},{}
    local function section(config,id,value)
        assert(not desired[config..":"..id], "object_conflict")
        desired[config..":"..id]={kind="section",config=config,section=id,after=value}
    end
    local function field(config,id,key,value)
        shared[config..":"..id..":"..key]={kind="field",config=config,section=id,option=key,after=value}
    end
    local lan=(snapshot.network or {}).lan
    assert(lan and (lan.device or lan.ifname),"management_lan_missing")
    if not wireless then assert(caps.parents[cfg.global.parent],"unsafe_parent") end
    local names={}
    for slot,o in ipairs(cfg.outlets)do if o.enabled=="1" then
        local name="cp_"..o.id;names[#names+1]=name
        local interface={[".type"]="interface",proto="dhcp",metric=tostring(100+slot),
            defaultroute="1",peerdns="1",ipv6="0"}
        if wireless then
            -- 从 LuCI 全局待应用列表提交时也让 netifd 在停止 DHCP 客户端时退租。
            interface.release='1'
            -- 由 mtwifi 把 STA 动态挂到 DHCP 接口。绝不接管已有的第三方 STA。
            assert(caps.wireless_reconnect and caps.radios and caps.radios[o.radio],'wireless_unavailable')
            local radio=(snapshot.wireless or {})[o.radio]
            assert(not radio or radio.disabled~='1','wireless_unavailable')
            -- mtwifi.sh 会先给排序靠前的第三方 STA（哪怕 disabled=1）分配唯一 apcli 槽位，
            -- 因此同射频下任何非本插件受管的 STA 都必须报错拦截，防止静默占槽。
            for id,w in pairs(snapshot.wireless or {}) do
                if w['.type']=='wifi-iface' and w.mode=='sta' and w.device==o.radio then
                    assert(id:match('^cp_[a-z][a-z0-9_]*$') and w.campus_portal_owner=='campus-portal','radio_sta_conflict')
                end
            end
            -- mtwifi-cfg-ucode 不支持 wifi-iface.macaddr 覆写 STA MAC，直接使用射频独立硬件 MAC。
            local sta={['.type']='wifi-iface',mode='sta',network=name,device=o.radio,campus_portal_owner='campus-portal',
                ssid=o.ssid,encryption=o.encryption}
            if o.bssid~='' then sta.bssid=o.bssid end
            if o.encryption~='none' then sta.key=o.key end
            section('wireless',name,sta)
        else
            interface.device=U.outlet_device(cfg,slot,o)
            section("network","cp_dev"..slot,{[".type"]="device",type="macvlan",name=interface.device,
                ifname=cfg.global.parent,mode="private",macaddr=o.mac})
        end
        section("network",name,interface)
    end end
    assert(#names>0,"no_outlets")
    local lan_zone
    for id,s in pairs(snapshot.firewall or {})do
        if s[".type"]=="zone" then
            if s.name=="cpwan" and id~="cp_zone" then error("zone_conflict")end
            local networks=type(s.network)=="table" and s.network or {s.network}
            for _,v in ipairs(networks)do if v=="lan" then lan_zone=s.name end end
        elseif s[".type"]=="defaults" then
            for _,k in ipairs({"flow_offloading","flow_offloading_hw"})do if s[k] then field("firewall",id,k,"0")end end
        end
    end
    assert(lan_zone,"management_zone_missing")
    section("firewall","cp_zone",{[".type"]="zone",name="cpwan",network=names,input="REJECT",
        output="ACCEPT",forward="REJECT",masq="1",mtu_fix="1",family="ipv4"})
    section("firewall","cp_forward",{[".type"]="forwarding",src=lan_zone,dest="cpwan",family="ipv4"})
    section("firewall","cp_include",{[".type"]="include",type="script",path="/usr/libexec/campus-portal-firewall",fw4_compatible="1"})
    return desired,shared
end
function M.build(cfg,snapshot,caps,journal)
    local desired,shared=M.desired(cfg,snapshot,caps)
    local operations={}
    local prior={}
    for _,op in ipairs(journal and journal.operations or {})do if op.config~="campus_portal" then
        local k=op.kind=="file" and op.path or op.config..":"..op.section..(op.option and ":"..op.option or "")
        assert(U.equal(M.current(op,snapshot),op.after),"ownership_conflict")
        prior[k]=op
    end end
    for _,op in pairs(desired)do
        local k=op.config..":"..op.section
        local now=M.current(op,snapshot);local previous=prior[k];prior[k]=nil
        assert(previous or not now,"object_conflict")
        if previous then op.before=previous.before else op.before=now end;op.current=now
        operations[#operations+1]=op
    end
    for _,op in pairs(shared)do
        local k=op.kind=="file" and op.path or op.config..":"..op.section..":"..op.option
        local now=M.current(op,snapshot);local previous=prior[k];prior[k]=nil
        if previous then op.before=previous.before else op.before=now end;op.current=now
        if not U.equal(op.before,op.after)or not U.equal(now,op.after)then operations[#operations+1]=op end
    end
    -- Removed objects/fields restore their original value in the same transaction.
    for _,old in pairs(prior)do
        local op=U.copy(old);op.current=op.after;op.after=op.before;op.retired=true;operations[#operations+1]=op
    end
    table.sort(operations,function(a,b)
        return (a.config or "zz")..(a.section or a.path)..(a.option or "") < (b.config or "zz")..(b.section or b.path)..(b.option or "")
    end)
    return {operations=operations,config=U.copy(cfg),warnings={
        "有线最多十路，无线每个频段最多一路。",
        "网络应用可能短暂中断上网；90 秒内需在页面确认管理连接。无线出口变更会重载 Wi-Fi。",
        "仅公网探测成功的出口加入分流；确认管理连接不代表校园认证通过。",
        "原生 nftables 管理 IPv4 分流；启用时阻止受管理 LAN 的 IPv6 上游转发，保留局域网 IPv6；停用时撤销。",
        "出口按静态权重分配。自动重启默认为关闭。"
    }}
end
function M.restore(operations,snapshot)
    local changes,conflicts={},{}
    for _,op in ipairs(operations)do
        if U.equal(M.current(op,snapshot),op.after) then
            local x=U.copy(op);x.current=x.after;x.after=x.before;changes[#changes+1]=x
        else conflicts[#conflicts+1]={config=op.config,section=op.section,option=op.option,path=op.path}end
    end
    return changes,conflicts
end
return M
