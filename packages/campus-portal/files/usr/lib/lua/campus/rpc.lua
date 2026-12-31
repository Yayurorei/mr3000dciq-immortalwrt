-- rpcd 只返回白名单字段和错误码，无线密钥与账号密码都不回显。
local U=require("campus.util")
local C=require("campus.config")
local T=require("campus.transaction")
local Native=require("campus.native")
local S=require("campus.system")
local Wifi=require('campus.wifi')
local HQoS=require('campus.hqos')
local M={}
local Status=require('campus.status')
function M.status(bus)
    local s=U.load('/var/run/campus-portal/status.json')
    -- 两秒轮询只读 main，快照缺失或与当前配置不兼容时才解析全部出口。
    local raw=bus:call('uci','get',{config='campus_portal',section='main'})
    local values=raw and raw.values
    local main=values and (values.main or values)
    if not s or s.version~=Status.version or not main or s.mode~=(main.mode or C.defaults.mode) then
        local cfg=C.load(bus)
        s=Status.snapshot(cfg,{})
        main=cfg.global
    end
    -- 硬件开关由固件外部管理，轮询时独立读取，不重复执行完整能力检查。
    s.hnat=require('campus.hnat').status()
    s.enabled=main.enabled=='1'
    s.now_ts=os.time()
    if s.running and (not s.updated_at or U.now()<s.updated_at or U.now()-s.updated_at>15) then
        s.running=false;s.stale=true
        for _,o in ipairs(s.outlets) do
            o.online=false;o.forwarding_ready=false;o.state='down';o.code='daemon_status_stale';o.weight_share=0;o.wifi=nil
        end
        for _,p in ipairs(s.pins) do
            p.active_outlet='';p.active_device=''
            if p.enabled then p.state='unavailable' end
        end
    end
    return s
end
function M.sanitize(value,key)
    if key=='key' or key=='ssid' or key=='bssid' or key=='username' or key=='password' or key=='mac' or key=='actual_mac' or key=='ip' then return '[redacted]' end
    if type(value)=='string' then
        local clean=value:gsub('%d+%.%d+%.%d+%.%d+','[redacted]'):gsub('%x%x:%x%x:%x%x:%x%x:%x%x:%x%x','[redacted]')
        return clean
    end
    if type(value)~='table' then return value end
    local t={}
    for k,v in pairs(value) do t[k]=M.sanitize(v,k) end
    return t
end
-- iwinfo 以 WPA 版本数组和认证套件描述热点，不能把未知加密方式当成开放网络。
local function encryption(e)
    if type(e)=='string' then return e end
    if type(e)~='table' then return 'unsupported' end
    if e.enabled==false or e.enabled==0 then return 'none' end
    local kinds={}
    for _,auth in ipairs(type(e.authentication)=='table' and e.authentication or {}) do
        kinds[tostring(auth):lower()]=true
    end
    if kinds.sae then return kinds.psk and 'sae-mixed' or 'sae' end
    if not kinds.psk then return 'unsupported' end
    local versions={}
    for _,v in ipairs(type(e.wpa)=='table' and e.wpa or {e.wpa}) do versions[tostring(v)]=true end
    if versions['1'] then return versions['2'] and 'psk-mixed' or 'psk' end
    return versions['2'] and 'psk2' or 'unsupported'
end
function M.scan(bus,radio)
    local band=assert(U.radios[radio],'invalid_radio')
    -- 射频创建和 IFF_UP 并不同步，重试时必须重新读取接口状态。
    local response
    for attempt=1,2 do
        if attempt==2 then require('nixio').nanosleep(1,500000000) end
        local flags=tonumber(U.read('/sys/class/net/'..band.ap..'/flags',32) or '') or 0
        if flags%2==1 and not Wifi.reloading() then
            local ok,r=pcall(bus.call,bus,'iwinfo','scan',{device=band.ap})
            if ok and type(r)=='table' and type(r.results)=='table' then response=r;break end
        end
    end
    assert(response,'wireless_reloading')
    local results={}
    for _,ap in ipairs(response.results) do
        if type(ap)=='table' and type(ap.bssid)=='string' and ap.bssid:match('^%x%x:%x%x:%x%x:%x%x:%x%x:%x%x$') then
            results[#results+1]={ssid=type(ap.ssid)=='string' and ap.ssid or '',bssid=ap.bssid:lower(),
                channel=tonumber(ap.channel) or 0,signal=tonumber(ap.signal) or -127,encryption=encryption(ap.encryption)}
        end
    end
    table.sort(results,function(a,b)
        if a.signal==b.signal then return a.bssid<b.bssid end
        return a.signal>b.signal
    end)
    return {results=results}
end
function M.execute(method,args)
    args=args or {}
    local bus=assert(require("ubus").connect())
    local function work()
        if method=="status" then return M.status(bus)
        elseif method=='hqos_status' then return HQoS.status(bus)
        elseif method=='hqos_save' then return T.lock(function() return HQoS.save(bus,args.config) end)
        elseif method=="scan" then return M.scan(bus,args.radio)
        elseif method=="config" then
            local snapshot=S.snapshot(bus,args.ubus_rpc_session)
            local cap=S.capabilities(bus,snapshot)
            return {version=Status.version,config=C.public(C.from_sections(snapshot.campus_portal,cap.parents)),capabilities=cap}
        elseif method=="plan" or method=="stage" then
            local cfg=U.decode(args.config)
            return T.lock(function()
                return Native.request(bus,args.ubus_rpc_session,cfg,method=='stage',args.prepare_wireless=='1')
            end)
        elseif method=="relogin" then
            assert(args.outlet=="all" or U.id(args.outlet),"invalid_outlet")
            local cfg=C.load(bus)
            assert(cfg.global.enabled=="1","service_disabled")
            local valid=args.outlet=='all'
            for _,o in ipairs(cfg.outlets) do if o.enabled=='1' and o.id==args.outlet then valid=true end end
            assert(valid,'invalid_outlet')
            U.write("/var/run/campus-portal/relogin",args.outlet)
            return {ok=true}
        elseif method=="diagnostics" then
            return M.sanitize({status=M.status(bus),capabilities=S.capabilities(bus),version=Status.version,config=C.public(C.load(bus))})
        end
        error("unknown_method")
    end
    local ok,result=pcall(work);bus:close()
    if not ok then error(result,0)end
    return result
end
local errors={
    wireless_reloading=true,hqos_apply_failed=true,hqos_write_failed=true,hqos_read_failed=true,hqos_restore_failed=true,
    invalid_hqos_config=true,invalid_hqos_enabled=true,invalid_hqos_bandwidth=true,invalid_hqos_percent=true,
    invalid_hqos_bypass_ip=true,invalid_hqos_low_ip=true,invalid_hqos_game_port=true,
    invalid_hqos_tier=true,invalid_hqos_sum=true,
    invalid_tcp_mode=true,invalid_hnat_flush=true,invalid_auto_reboot=true,invalid_vpn_only_dst4=true,
    pin_limit=true,invalid_pin=true,invalid_pin_scope=true,invalid_pin_match=true,
    duplicate_pin_priority=true,pin_outlet_missing=true,offload_conflict=true,
    invalid_radio=true,duplicate_radio=true,invalid_ssid=true,invalid_bssid=true,invalid_key=true,
    invalid_encryption=true,wireless_unavailable=true,scan_failed=true,radio_sta_conflict=true,wireless_reload_failed=true,
    generation_exhausted=true,conntrack_cleanup_failed=true,
    invalid_config=true,account_limit=true,outlet_limit=true,invalid_mode=true,wired_parent_required=true,invalid_parent=true,invalid_url=true,invalid_affinity=true,invalid_balance=true,invalid_balance_threshold=true,invalid_capacity=true,invalid_ping_host=true,invalid_fallback=true,
    invalid_probe=true,probe_body_required=true,invalid_timing=true,invalid_backoff=true,
    invalid_id=true,invalid_account=true,invalid_operator=true,
    invalid_mac=true,duplicate_mac=true,invalid_weight=true,
    invalid_enabled=true,invalid_category=true,account_incomplete=true,
    duplicate_account_category=true,no_outlets=true,dependencies_missing=true,
    unsafe_parent=true,management_lan_missing=true,management_zone_missing=true,
    zone_conflict=true,forwarding_conflict=true,forwarding_apply_failed=true,forwarding_read_failed=true,
    forwarding_gate_failed=true,forwarding_config_missing=true,forwarding_invalid_config=true,
    forwarding_ownership_conflict=true,forwarding_update_failed=true,forwarding_verify_failed=true,
    forwarding_cleanup_failed=true,forwarding_firewall_reload_failed=true,forwarding_route_read_failed=true,
    forwarding_lan_missing=true,forwarding_zone_missing=true,forwarding_lock_failed=true,firewall_reload_failed=true,
    object_conflict=true,ownership_conflict=true,confirmation_pending=true,other_changes_pending=true,
    transaction_busy=true,session_failed=true,stage_restore_failed=true,preview_expired=true,preview_stale=true,confirmation_expired=true,
    nothing_pending=true,invalid_outlet=true,service_disabled=true,unknown_method=true,
    daemon_boot_enable_failed=true,daemon_boot_disable_failed=true,daemon_start_failed=true,daemon_stop_failed=true,forwarding_reload_failed=true
}
function M.safe_error(message)
    local code=tostring(message):match("([a-z0-9_]+)$")
    return errors[code] and code or "internal_error"
end
return M
