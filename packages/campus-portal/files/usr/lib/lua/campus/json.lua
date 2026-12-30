-- 按接口约定区分空列表和空对象，保留 nft 的空判决值。
-- Preserve null verdicts and distinguish empty RPC arrays from empty objects
-- on OpenWrt cjson versions without array_mt. Keys are schema fields only.
local json=require('cjson')
assert(json.null~=nil,'json_null_support_required')
local M=setmetatable({}, {__index=json})
local arrays={'accounts','outlets','pins','events','probes','vpn_only_dst4','missing',
    'offload_details','results','changes','warnings','conflicts','bypass_ip','low_ip','game_port','queues'}
function M.encode(v)
    local s=json.encode(v)
    if type(v)=='table' and (v.version or v.changes or v.conflicts or v.results or v.installed) then
        for _,key in ipairs(arrays) do s=s:gsub('("'..key..'":){}','%1[]') end
    end
    return s
end
return M
