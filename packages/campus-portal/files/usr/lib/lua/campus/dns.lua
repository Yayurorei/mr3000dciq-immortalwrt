local U=require('campus.util')
local M={}
local function word(n)return string.char(math.floor(n/256)%256,n%256)end
local function uint(s,p,count)
    local v=0;for i=p,p+count-1 do local b=s:byte(i);if not b then return nil end;v=v*256+b end;return v
end
local function skip(s,p)
    for _=1,128 do
        local length=s:byte(p);if not length then return nil end
        if length==0 then return p+1 end
        if length>=192 then return s:byte(p+1)and p+2 or nil end
        if length>63 or p+length>#s then return nil end
        p=p+length+1
    end
end
function M.parse(data,id)
    if type(data)~='string'or #data<12 or uint(data,1,2)~=id then return nil end
    local flags=uint(data,3,2)
    if flags<32768 or math.floor(flags/2048)%16~=0 or math.floor(flags/512)%2~=0 or flags%16~=0 or uint(data,5,2)~=1 then return nil end
    local count=uint(data,7,2);if count>64 then return nil end
    local p=skip(data,13);if not p then return nil end;p=p+4
    for _=1,count do
        p=skip(data,p);if not p then return nil end
        local kind,class,ttl,size=uint(data,p,2),uint(data,p+2,2),uint(data,p+4,4),uint(data,p+8,2)
        if not size or p+9+size>#data then return nil end
        if kind==1 and class==1 and size==4 then
            local bytes={data:byte(p+10,p+13)}
            return table.concat(bytes,'.'),math.min(ttl,600)
        end
        p=p+10+size
    end
end
function M.resolve(host,source,servers,slot)
    if U.ip(host)then return host end
    local path=slot and('/var/run/campus-portal/dns-'..slot..'.json')
    local cache=path and U.load(path)or{}
    if not cache or cache.source~=source then cache={source=source,hosts={}}end
    cache.hosts=cache.hosts or{}
    local old=cache.hosts[host];if old and old.expires>U.now()and U.ip(old.ip)then return old.ip end
    if not servers or #servers==0 then
        servers={};local seen={}
        for server in (U.read('/tmp/resolv.conf.d/resolv.conf.auto')or''):gmatch('nameserver%s+([%d%.]+)')do
            if U.ip(server)and not seen[server]then servers[#servers+1]=server;seen[server]=true end
        end
    end
    local n=require('nixio');local sock=n.socket('inet','dgram');if not sock then return nil end
    local ok,result=pcall(function()
        assert(sock:bind(source,0));sock:setblocking(false)
        local id=tonumber(U.token():sub(1,4),16);local labels={}
        for label in host:gmatch('[^.]+')do assert(#label<=63);labels[#labels+1]=string.char(#label)..label end
        local packet=word(id)..word(256)..word(1)..string.rep('\0',6)..table.concat(labels)..'\0'..word(1)..word(1)
        local allowed={}
        for _,server in ipairs(servers)do if U.ip(server)then sock:sendto(packet,server,53);allowed[server]=true end end
        local deadline=U.now()+1
        while U.now()<deadline do
            local data,server,port=sock:recvfrom(4096)
            if data and allowed[server]and port==53 then
                local address,ttl=M.parse(data,id)
                if address then
                    cache.hosts[host]={ip=address,expires=U.now()+ttl}
                    if path then U.write(path,cache)end
                    return address
                end
            end
            n.nanosleep(0,20000000)
        end
    end)
    sock:close();return ok and result or nil
end
return M
