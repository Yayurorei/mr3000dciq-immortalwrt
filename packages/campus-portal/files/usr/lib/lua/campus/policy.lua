-- 按出口身份分配高字节标记，维护分流桶和固定出口。
local U=require('campus.util')
local M={seed=0xc21a5eed,version=21}

-- Smooth weighted round robin. Reduce equal and proportional weights first.
local function gcd(a,b)
    while b~=0 do a,b=b,a%b end
    return a
end
function M.round(list)
    local scores,total,divisor={},0,0
    for i,o in ipairs(list) do
        scores[i]=0
        total=total+o.weight
        divisor=gcd(divisor,o.weight)
    end
    local result={}
    if total==0 then return result end
    for i=1,total/divisor do
        local best=1
        for j,o in ipairs(list) do
            scores[j]=scores[j]+o.weight
            if scores[j]>scores[best] then best=j end
        end
        scores[best]=scores[best]-total
        result[i]=list[best].slot
    end
    return result
end

-- Lua arrays are one-based. nft key k is always stored at k+1.
function M.buckets(all,live,previous)
    local base,spare=M.round(all),M.round(live)
    local home,active,up={},{},{}
    for _,o in ipairs(live) do up[o.slot]=true end
    local cursor,counts=0,{}
    for i=1,256 do
        local slot=#base>0 and base[1+(i-1)%#base] or 0
        home[i]=slot
        counts[slot]=(counts[slot] or 0)+1
    end
    -- Keep at least one bucket for each positive configured weight.
    for _,o in ipairs(all) do
        if not counts[o.slot] then
            local donor=1
            for i=2,256 do if counts[home[i]]>counts[home[donor]] then donor=i end end
            counts[home[donor]]=counts[home[donor]]-1
            home[donor]=o.slot;counts[o.slot]=1
        end
    end
    for i=1,256 do
        local held=previous and previous[i]
        if up[home[i]] then active[i]=home[i]
        elseif up[held] then active[i]=held
        elseif #spare>0 then
            active[i]=spare[1+cursor%#spare]
            cursor=cursor+1
        else active[i]=0 end
    end
    return home,active
end

function M.pins(pins,all,live,previous)
    local selected,bySlot,byId,ordered={},{},{},U.copy(pins)
    for _,o in ipairs(all) do byId[o.id]=o end
    for _,o in ipairs(live) do bySlot[o.slot]=o end
    table.sort(ordered,function(a,b)
        if a.priority==b.priority then return a.id<b.id end
        return a.priority<b.priority
    end)
    for _,p in ipairs(ordered) do
        local preferred=byId[p.preferred_outlet]
        local held=p.sticky_failover=='1' and previous and previous[p.id]
        local chosen=bySlot[held] or (preferred and bySlot[preferred.slot])
        local operator=preferred and preferred.operator
        if not chosen and operator then
            for _,o in ipairs(live) do if o.operator==operator then chosen=o;break end end
        end
        chosen=chosen or live[1]
        if p.enabled=='1' and chosen then
            selected[p.id]=chosen.slot
            p.active=chosen
        elseif held then selected[p.id]=held end
    end
    return ordered,selected
end

-- 无线切换目标热点或 DHCP 掩码变化后，即使 IP 相同也不能沿用旧出口身份。
function M.binding(o)
    return {slot=o.slot,ip=o.ip,mask=o.mask,gateway=o.gateway,device=o.device,mac=o.mac,
        ssid=o.ssid,bssid=o.bssid,account=o.account,operator=o.operator,username=o.username,category=o.category}
end
function M.allocate(seq,o,in_use)
    local identity=M.binding(o)
    local turn=(seq.turn or seq.counter)+1
    for _,old in pairs(seq.bindings) do
        if U.equal(M.binding(old.identity),identity) then
            seq.turn=turn;old.used_seq=turn
            return old.mark_id
        end
    end
    local id
    if seq.counter<255 then
        seq.counter=seq.counter+1
        id=seq.counter
    elseif type(in_use)=='table' then
        in_use=in_use.in_use or in_use.blocked or in_use
        -- 必须由写入器确认已退休。旧记录没有使用序号，按原分配顺序冷却。
        local oldest=math.huge
        for i=1,255 do
            local old=seq.bindings['m'..i]
            if old and not in_use[i] and (old.used_seq or i)<oldest then
                id,oldest=i,old.used_seq or i
            end
        end
    end
    if not id then return nil,'generation_exhausted' end
    seq.turn=turn
    seq.bindings['m'..id]={identity=identity,mark_id=id,used_seq=turn}
    return id
end
function M.build(c,list,previous)
    local all,key={},{}
    for slot,o in ipairs(c.cfg.outlets) do
        local link=c.outlets['cp_'..o.id]
        if o.enabled=='1' then
            all[#all+1]={slot=slot,id=o.id,weight=o.weight,operator=link.operator}
            key[#key+1]=slot..'/'..o.id..'/'..o.weight..'/'..o.account
        end
    end
    for _,p in ipairs(c.cfg.pins) do
        key[#key+1]=table.concat({p.id,p.enabled,p.preferred_outlet,p.sticky_failover,p.match_type,p.match_value},'/')
    end
    local hash=5381
    for b in table.concat(key,'|'):gmatch('.') do hash=(hash*33+b:byte())%4294967296 end
    local s={boot_id=c.boot_id,policy_version=M.version,config_hash=U.hex(hash),seed=M.seed}
    if not previous or previous.boot_id~=s.boot_id or previous.config_hash~=s.config_hash
        or previous.policy_version~=s.policy_version or previous.seed~=s.seed then previous={} end
    s.home,s.active=M.buckets(all,list,previous.resume or previous.active)
    local pins
    pins,s.active_pin_slots=M.pins(c.cfg.pins,all,list,previous.active_pin_slots)
    -- Keep the last nonempty assignment through a deliberate zero-member gate.
    s.resume=#list>0 and s.active or previous.resume
    return s,pins
end
return M
