
local U=require("campus.util")
local M={}
function M.escape(s)
    return (tostring(s):gsub("[^%w%-_%.~]",function(c)return string.format("%%%02X",c:byte())end))
end
local function endpoint(config,path)
    return config.portal:gsub("/+$","").."/portal/"..path
end

function M.load_config(config,ip)
    local encoded=M.escape(require("nixio").bin.b64encode(ip))
    local url=endpoint(config,"page/loadConfig").."?callback=dr0001&wlan_user_ip="..encoded.."&jsVersion=4.5.2&lang=zh"
    local argv,input,deadline=M.request(url,ip,config.status_timeout)
    local r=require("campus.process").run(argv,input,deadline)
    local http=M.response(r)
    if r.code~=0 or http~=200 then return nil,http end
    local body=U.decode(r.out:match("^%s*dr0001%s*%((%b{})%)%s*;?%s*$"))
    local d=body and body.data
    if body and tonumber(body.code)==1 and type(d)=="table" and tonumber(d.login_method)==1
        and tonumber(d.no_filter_accandpwd)==1 and type(d.program_index)=="string" and d.program_index~=""
        and type(d.page_index)=="string" and d.page_index~="" then return d end
    -- 门户页面格式变化也会导致读取失败，保留 HTTP 状态以免误拆 STA。
    return nil,http
end

function M.login(config,account,outlet,ip,page)
    assert(U.ip(ip) and U.url(config.portal))
    local operator={campus="xyw",telecom="telecom",mobile="cmcc",unicom="unicom"}
    assert(operator[account.operator]~=nil and (outlet.category=="computer" or outlet.category=="mobile"))
    local user=","..(outlet.category=="computer" and "0" or "1")..","..account.username.."@"..operator[account.operator]
    local nixio=require("nixio")
    local xor,b64=nixio.bit.bxor,nixio.bin.b64encode
    local key=0
    for i=1,#ip do key=xor(key,ip:byte(i)) end
    local values={
        {"callback","dr1003"},{"login_method",page.login_method},{"user_account",b64(user)},{"user_password",b64(account.password)},
        {"wlan_user_ip",ip},{"wlan_user_ipv6",""},{"wlan_user_mac","000000000000"},{"wlan_ac_ip",""},
        {"wlan_ac_name",""},{"jsVersion","4.5.2"},{"terminal_type",outlet.category=="computer" and "1" or "2"},
        {"program_index",page.program_index},{"page_index",page.page_index},{"is_base64encode","1"}
    }
    local parts={}
    for _,v in ipairs(values) do
        local encoded=tostring(v[2]):gsub(".",function(c) return string.format("%02x",xor(key,c:byte())) end)
        parts[#parts+1]=v[1].."="..encoded
    end
    return endpoint(config,"login?")..table.concat(parts,"&").."&encrypt=1&v="..math.floor(U.now()*100).."&lang=zh"
end
function M.parse(body)
    if type(body)~="string" or #body>16384 then return {kind="temporary",code="invalid_response"}end
    body=body:gsub("^\239\187\191",""):match("^%s*(.-)%s*$")
    if body:sub(1,1)~="{" then
        body=body:match("^[%a_][%w_]*%s*%(%s*(%b{})%s*%)%s*;?%s*$")
    end
    local data=U.decode(body)
    if not data then return {kind="temporary",code="invalid_response"}end
    if data.result==1 or data.result=="1" or data.result=="ok" then return {kind="accepted",code="portal_accepted"}end
    -- 校园网可能把 LDAP 拒绝原因拼在错误号之后，其他未知错误仍允许重试。
    local message=data.msg or data.message
    if message=="账号或密码错误" or message=="用户名或密码错误" or message=="Password Error"
        or type(message)=='string' and (message:lower():find('ldap auth error',1,true)
            or message:find('账号或者密码错误',1,true)) then
        return {kind="credentials",code="credentials_rejected"}
    end
    return {kind="temporary",code="portal_rejected"}
end
function M.response(result)
    local status
    for code in (result.err or ''):gmatch("HTTP/[%d%.]+%s+(%d%d%d)") do status=tonumber(code)end
    return status
end
function M.status_response(body,ip,account)
    local unknown={kind='unknown',code='portal_status_invalid'}
    if type(body)~='string'or #body>16384 then return unknown end
    body=body:gsub('^\239\187\191',''):match('^%s*(.-)%s*$')
    local data=U.decode(body:match('^campusStatus%s*%(%s*(%b{})%s*%)%s*;?%s*$') or body:match('^%b{}$'))
    if not data then return unknown end
    if data.v46ip~=ip and data.v4ip~=ip then return {kind='unknown',code='portal_status_identity_mismatch'}end
    if (data.result==1 or data.result=='1')and type(data.uid)=='string'and data.uid~=''then
        -- 只核对完整的“账号@运营商”。脱敏、无后缀或格式异常时沿用原判定。
        local username=account and account.username
        local prefix=data.uid:match('^([^@%s*]+)@[%w_.%-]+$')
        if prefix and type(username)=='string' and username~='' and prefix:lower()~=username:lower() then
            return {kind='offline',authenticated=false,code='portal_uid_mismatch'}
        end
        return {kind='online',authenticated=true,code='portal_online'}
    elseif data.result==0 or data.result=='0'then
        return {kind='offline',authenticated=false,code='portal_offline'}
    end
    return unknown
end
function M.status(config,ip,account)
    local url=config.portal_status_url..(config.portal_status_url:find('?',1,true)and'&'or'?')..'callback=campusStatus&v='..math.floor(U.now()*100)
    local argv,input=M.request(url,ip,config.status_timeout)
    local at=U.now();local response=require('campus.process').run(argv,input,config.status_timeout)
    local result
    if response.reason=='exited'and response.code==0 and M.response(response)==200 then result=M.status_response(response.out,ip,account)
    else result={kind='unknown',code=response.reason=='timeout'and'portal_status_timeout'or'portal_status_unreachable'}end
    result.attempt={source='portal_status',code=result.code,http=M.response(response),elapsed=U.now()-at}
    return result
end
function M.probe(result,config)
    if result.reason~="exited" or result.code~=0 then return false end
    if M.response(result)~=tonumber(config.probe_status) then return false end
    if result.err:lower():find("\n%s*location:") then return false end
    if config.probe_body and config.probe_body~="" then return result.out==config.probe_body end
    return tonumber(config.probe_status)==204 and result.out==""
end
function M.request(url,ip,timeout)
    assert(U.url(url) and U.ip(ip))
    return {"/usr/bin/wget","--no-proxy","--inet4-only","--tries=1","--timeout="..timeout,
        "--max-redirect=0","--bind-address="..ip,"--server-response","--no-verbose","-O","-","-i","-"},url.."\n",timeout+1
end
return M

