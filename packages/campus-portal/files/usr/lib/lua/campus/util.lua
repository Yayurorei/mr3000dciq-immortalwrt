-- 设备名只在这里定义，配置校验、驱动和转发共用同一张映射表。
local M = {}
M.radios={
    MT7981_1_1={sta='apcli0',ap='ra0'},
    MT7981_1_2={sta='apclix0',ap='rax0'}
}
function M.wireless(cfg)
    return (cfg.global or cfg).mode=='wireless'
end
function M.outlet_device(cfg,slot,outlet)
    if not M.wireless(cfg) then return 'cpv'..slot end
    local o=outlet or (cfg.outlets or {})[slot]
    local radio=o and M.radios[o.radio]
    return radio and radio.sta or ''
end
-- 防止把插件自己的虚拟设备再次选作物理上游。
function M.virtual_device(dev)
    if dev:match('^cpv%d+$') then return true end
    for _,radio in pairs(M.radios) do if dev==radio.sta then return true end end
    return false
end
local json = require("campus.json")
json.encode_sparse_array(true, 1, 100000)
function M.copy(v)
    if type(v) ~= "table" then return v end
    local t = {}; for k,x in pairs(v) do t[k]=M.copy(x) end; return t
end
function M.equal(a,b)
    if type(a) ~= type(b) then return false end
    if type(a) ~= "table" then return a==b end
    for k,v in pairs(a) do if not M.equal(v,b[k]) then return false end end
    for k in pairs(b) do if a[k]==nil then return false end end
    return true
end
function M.clean(s)
    if not s then return nil end
    local t={}; for k,v in pairs(s) do
        if k==".type" or k:sub(1,1)~="." then t[k]=M.copy(v) end
    end
    return t
end
function M.read(p,limit)
    local f=io.open(p,"rb"); if not f then return nil end
    local s=f:read((limit or 262144)+1) or "";f:close()
    if #s>(limit or 262144) then return nil end
    return s
end
function M.decode(s)
    if type(s)~="string" then return nil end
    local ok,v=pcall(json.decode,s); if ok and type(v)=="table" then return v end
end
function M.load(p) return M.decode(M.read(p,4194304)) end
function M.write(p,value)
    local n=require("nixio"); local f=assert(n.open(p..".new","w","600"))
    local data=type(value)=="string" and value or json.encode(value)
    local i=0
    while i<#data do local count=assert(f:write(data,i));assert(count>0);i=i+count end
    f:sync();f:close();assert(os.rename(p..".new",p))
end
function M.now()
    return tonumber((M.read("/proc/uptime",128) or ""):match("^([%d%.]+)")) or 0
end
function M.token()
    local f=assert(io.open("/dev/urandom","rb"));local s=f:read(16);f:close()
    return (s:gsub(".",function(c)return string.format("%02x",c:byte())end))
end
function M.id(s) return type(s)=="string" and #s<=16 and s:match("^[a-z][a-z0-9_]*$")~=nil end
-- 校验有效单播 MAC 地址，显式拒绝全零和多播地址。
function M.mac(s)
    if type(s)~='string' or not s:match('^%x%x:%x%x:%x%x:%x%x:%x%x:%x%x$') then return false end
    local lower=s:lower()
    if lower=='00:00:00:00:00:00' then return false end
    return tonumber(lower:sub(1,2),16)%2==0
end
function M.ip(s)
    if type(s)~="string" then return false end
    local count=0
    for x in s:gmatch("[^.]+") do
        if not x:match("^%d+$") or tonumber(x)>255 or (#x>1 and x:sub(1,1)=='0') or #x>3 then return false end
        count=count+1
    end
    return count==4 and s:match("^%d+%.%d+%.%d+%.%d+$")~=nil
end
-- netifd 的 up、设备、地址和默认路由必须同时就绪，单有地址不能认证或结束续租。
local function unicast(ip)
    if not M.ip(ip) then return false end
    local first=tonumber(ip:match('^%d+'))
    return first>0 and first~=127 and first<224
end
function M.link_address(v,dev)
    local a=(v['ipv4-address'] or {})[1] or {}
    local gateway
    for _,r in ipairs(v.route or {}) do
        if r.target=='0.0.0.0' and r.mask==0 and unicast(r.nexthop) then
            gateway=r.nexthop
            break
        end
    end
    local reason
    local bound=v.l3_device or v.device
    if not v.up or not unicast(a.address) or not gateway then reason='wait_address'
    elseif bound~=dev then reason='device_mismatch' end
    return a.address,a.mask,gateway,reason
end
function M.subnet(ip,mask)
    assert(M.ip(ip) and type(mask)=="number" and mask>=0 and mask<=32 and mask==math.floor(mask))
    local value=0;for octet in ip:gmatch("%d+")do value=value*256+tonumber(octet)end
    local unit=2^(32-mask);value=math.floor(value/unit)*unit
    local octets={}
    for shift=3,0,-1 do local power=256^shift;octets[#octets+1]=tostring(math.floor(value/power));value=value%power end
    return table.concat(octets,".").."/"..mask
end
function M.url(s)
    if type(s)~="string" or #s>8192 or s:find("[%s%c]") or s:find("[\"'<>\\]") then return false end
    local scheme,host,port,tail=s:match("^(https?)://([%w%.%-]+):?(%d*)(/.*)$")
    if not scheme or host:sub(1,1)=="-" or host:find("..",1,true) then return false end
    if port~="" and (tonumber(port)<1 or tonumber(port)>65535) then return false end
    return not tail:find("#",1,true)
end
function M.redact(v)
    if type(v)~="table" then return v end
    local t={};for k,x in pairs(v) do
        if k=="password" or k=="key" or k=="ubus_rpc_session" or k=="sid" then
            t[k.."_set"]=x~=nil and x~=""
        else t[k]=M.redact(x) end
    end; return t
end
function M.mkdir(p) local f=require("nixio.fs"); f.mkdir(p,"700") end
-- Lua builds with 32-bit integers cannot safely format a full unsigned word.
function M.hex(v)
    assert(type(v)=='number' and v>=0 and v<4294967296 and v%1==0,'invalid_u32')
    return string.format('0x%04x%04x',math.floor(v/65536),v%65536)
end
function M.mark(id)
    assert(id>=1 and id<=255 and id%1==0,'invalid_route_mark')
    return M.hex(id*16777216)
end
function M.cidr(s)
    if type(s)~='string' then return end
    local a,m=s:match('^([%d.]+)/(%d%d?)$')
    if M.ip(a) and tonumber(m)<=32 then return M.subnet(a,tonumber(m)) end
end
function M.ifindex(dev)
    return tonumber(M.read('/sys/class/net/'..dev..'/ifindex',32)) or 0
end
function M.boot()
    return assert((M.read('/proc/sys/kernel/random/boot_id',128) or ''):match('^([%x%-]+)'), 'boot_id_missing')
end
return M
