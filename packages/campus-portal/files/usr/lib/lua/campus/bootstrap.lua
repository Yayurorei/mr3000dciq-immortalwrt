-- 首次安装为未启用的出口补齐本地 MAC，运行中的配置保持原样。
local C=require('campus.config')
local T=require('campus.transaction')
local M={}
function M.initialize(bus)
    return T.lock(function()
        -- Package installation must never rewrite an active configuration.
        if T.journal()then return false end
        local cfg=C.load(bus)
        if cfg.global.enabled~='0'then return false end
        local missing=false
        for _,o in ipairs(cfg.outlets)do if o.mac==''then missing=true end end
        if not missing then return false end
        -- The normal validator generates and persists independent local MACs.
        -- Preserve explicit addresses, credentials and all saved preferences.
        T.save(bus,cfg)
        return true
    end)
end
function M.run()
    local bus=assert(require('ubus').connect())
    local ok,result=pcall(M.initialize,bus);bus:close()
    if not ok then error(result,0)end
    return result
end
return M
