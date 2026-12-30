local U=require("campus.util")
local function instance(P,readonly)
local M={}
local deadline
local function integer(v,low,high)return type(v)=='number'and v==math.floor(v)and v>=low and v<=high end
local function valid_slot(slot)assert(integer(slot,1,10),'invalid_outlet')end
local function start(slot,until_time)
    valid_slot(slot)
    assert(until_time==nil or(type(until_time)=='number'and until_time>U.now()and until_time<1e12),'invalid_route_deadline')
    deadline=until_time or U.now()+20
end
local function path(slot)return "/var/run/campus-portal/route-"..slot..".json"end
local function ip(args)
    local argv={"/sbin/ip","-4"};for _,v in ipairs(args)do argv[#argv+1]=tostring(v)end
    local remaining=deadline and deadline-U.now()or 3
    assert(remaining>0,'route_timeout')
    local ok,r=P.ok(argv,"",math.min(3,remaining));return ok,r.out,r
end
local function owned(line,spec)
    local pref,source,table_id=line:match('^(%d+):%s+from%s+(%S+)%s+lookup%s+(%d+)%s*$')
    return tonumber(pref)==spec.pref and (source==spec.ip or source==spec.ip..'/32')and tonumber(table_id)==spec.table
end
-- Reserve bits 24..31 only. Tailscale owns bits 16..23.
local function mark(id)assert(integer(id,1,255),'invalid_route_mark');return U.mark(id):gsub('^0x0','0x')..'/0xff000000'end
local function extra(spec)
    local slot=spec.table-20000
    local rules={{pref=950+slot,tail='from '..spec.ip..'/32 unreachable',args={'from',spec.ip..'/32','unreachable'}}}
    if spec.mark_id then
        rules[#rules+1]={pref=1100+slot,tail='from all fwmark '..mark(spec.mark_id)..' lookup '..spec.table,args={'fwmark',mark(spec.mark_id),'lookup',spec.table}}
        rules[#rules+1]={pref=1200+slot,tail='from all fwmark '..mark(spec.mark_id)..' unreachable',args={'fwmark',mark(spec.mark_id),'unreachable'}}
    end
    return rules
end
local function extra_owned(line,rule)
    local pref,tail=line:match('^(%d+):%s+(.-)%s*$')
    tail=tail and tail:gsub('from (%d+%.%d+%.%d+%.%d+) ', 'from %1/32 ')
    return tonumber(pref)==rule.pref and tail==rule.tail
end
local function rule_args(action,rule)
    local a={'rule',action,'pref',rule.pref};for _,v in ipairs(rule.args)do a[#a+1]=v end;return a
end
local function read_rules()
    local ok,rules=ip({'rule','show'});assert(ok,'route_read_failed');return rules
end
local builtin_tables = {default = 253, main = 254, ["local"] = 255}
local function read_table(id)
    local ok, output, result = ip({'route', 'show', 'table', id})
    if ok then return output end

    local err = result.err or ''
    assert(result.reason == 'exited' and result.code == 2, 'route_read_failed')
    if err:find('FIB table does not exist', 1, true) then return '' end
    assert(err:match('^%s*Dump terminated%s*$') and output:match('^%s*$'), 'route_read_failed')

    -- Some builds omit the extended acknowledgement on a missing table.
    -- The generic error alone cannot establish absence. Even a successful
    -- dump can warn on stderr that its contents are incomplete.
    ok, output, result = ip({'-j', '-N', 'route', 'show', 'table', 'all'})
    assert(ok and (result.err or ''):match('^%s*$') and output:match('^%s*%['), 'route_read_failed')
    local rows = assert(U.decode(output), 'route_read_failed')
    for _, row in ipairs(rows) do
        assert(type(row) == 'table' and type(row.dst) == 'string' and row.dst ~= '', 'route_read_failed')
        local table_id = row.table
        if table_id == nil then
            -- iproute2 omits the table attribute for main by default.
            table_id = builtin_tables.main
        elseif type(table_id) == 'string' then
            table_id = builtin_tables[table_id] or (table_id:match('^%d+$') and tonumber(table_id))
        end
        assert(integer(table_id, 1, 4294967295) and table_id ~= id, 'route_read_failed')
    end
    return ''
end
local function normalized(line)
    -- linkdown is kernel liveness, not a user-owned route attribute. Every
    -- other token, including metric/protocol/MTU/onlink, remains significant.
    return line:gsub('%s+linkdown',''):gsub('%s+',' '):gsub('^%s+',''):gsub('%s+$',''):gsub('^(%d+%.%d+%.%d+%.%d+)/32 ', '%1 ')
end
local function valid_record(spec,slot)
    assert(type(spec)=='table'and spec.pref==900+slot and spec.table==20000+slot and U.ip(spec.ip)and U.ip(spec.gateway)
        and type(spec.device)=='string'and #spec.device<=32 and spec.device:match('^[%w_.%-]+$')
        and type(spec.subnet)=='string'and spec.subnet:match('^[%d%.]+/%d+$')
        and(spec.mark_id==nil or integer(spec.mark_id,1,255)),'route_manifest_invalid')
end
local function canonical(spec)
    local routes={
        guard='unreachable default metric 32767',
        default='default via '..spec.gateway..' dev '..spec.device..' src '..spec.ip..' metric 1',
        subnet=spec.subnet..' dev '..spec.device..' scope link src '..spec.ip,
        gateway=spec.gateway..' dev '..spec.device..' scope link'
    }
    return routes
end
local function table_routes(spec,owned)
    local text = read_table(spec.table)
    assert(owned or text:match('^%s*$'),'route_table_conflict')
    local found,rows={},{}
    local expected=spec.routes or canonical(spec)
    for line in text:gmatch('[^\n]+')do
        line=normalized(line)
        local key
        for name,value in pairs(expected)do if normalized(value)==line then key=name end end
        assert(key and not found[key],'route_table_conflict');found[key]=true;rows[key]=line
    end
    return found,rows
end
local function check_policy()
    local manifests={}
    for slot=1,10 do local saved=U.load(path(slot));if saved then valid_record(saved,slot);manifests[#manifests+1]=saved end end
    local rules=read_rules()
    for line in rules:gmatch('[^\n]+')do
        local pref=tonumber(line:match('^(%d+):'))
        local standard=line:match('^0:%s+from all lookup local%s*$')or line:match('^32766:%s+from all lookup main%s*$')or line:match('^32767:%s+from all lookup default%s*$')
        local ours=false
        for _,saved in ipairs(manifests)do
            if owned(line,saved)then ours=true end
            for _,rule in ipairs(extra(saved))do if extra_owned(line,rule)then ours=true end end
        end
        assert(pref and(standard or pref>1210 or ours),'route_policy_conflict')
        -- Later VPN subnet tables are compatible. A second default route
        -- selected by an unconditional policy is an unsupported exit node.
        if not standard and not ours then
            local target=line:match('from all lookup (%d+)%s*$')
            if target then
                local routes=read_table(tonumber(target))
                assert(not ('\n'..routes):find('\ndefault '),'route_policy_conflict')
            end
        end
        local fwmark=line:match('fwmark%s+(%S+)')
        if fwmark then
            local value,mask=fwmark:match('^([^/]+)/([^/]+)$');value=tonumber(value or fwmark);mask=tonumber(mask)or 4294967295
            assert(value and mask>=0 and mask<=4294967295,'route_policy_conflict')
            assert(mask < 0x01000000 or ours,'route_mark_conflict')
        end
    end
    return rules
end
function M.clear(slot,until_time)
    start(slot,until_time)
    local old=U.load(path(slot))
    if old then
        valid_record(old,slot)
        table_routes(old,true)
        -- Match the complete rule we own; never delete a foreign rule by priority alone.
        for line in read_rules():gmatch('[^\n]+')do if owned(line,old)then
            assert(ip({"rule","del","pref",old.pref,"from",old.ip.."/32","lookup",old.table}),'route_cleanup_failed')
        end end
        for _,rule in ipairs(extra(old))do
            for line in read_rules():gmatch('[^\n]+')do if extra_owned(line,rule)then
                assert(ip(rule_args('del',rule)),'route_cleanup_failed')
            end end
        end
        if read_table(old.table)~=''then assert(ip({"route","flush","table",old.table}),'route_cleanup_failed')end
        local remaining=read_rules()
        for line in remaining:gmatch('[^\n]+')do
            assert(not owned(line,old),'route_cleanup_failed')
            for _,rule in ipairs(extra(old))do assert(not extra_owned(line,rule),'route_cleanup_failed')end
        end
        assert(read_table(old.table):match('^%s*$'),'route_cleanup_failed')
        os.remove(path(slot))
    end
end
function M.install(slot,link,until_time)
    start(slot,until_time)
    assert(type(link)=='table'and U.ip(link.ip)and U.ip(link.gateway)and type(link.device)=='string'and #link.device<=32 and link.device:match('^[%w_.%-]+$')
        and(link.mask==nil or integer(link.mask,0,32))and(link.mark_id==nil or integer(link.mark_id,1,255)),'invalid_route_identity')
    -- Preflight before clearing an old identity: a new external policy must
    -- never make a rejected reconfiguration partially mutate owned routes.
    local rules=check_policy()
    local old=U.load(path(slot))
    local spec={pref=900+slot,table=20000+slot,ip=link.ip,gateway=link.gateway,device=link.device,subnet=U.subnet(link.ip,link.mask or 32)}
    if old then valid_record(old,slot)end
    local prior=old and U.copy(old);if prior then prior.routes=nil;prior.mark_id=nil end
    local same=prior and U.equal(prior,spec)
    if old and old.mark_id and not link.mark_id and old.ip==spec.ip and old.device==spec.device and old.subnet~=spec.subnet then
        error('route_identity_changed') -- The gate must withdraw this generation before a prefix change.
    end
    spec.mark_id=link.mark_id or(same and old.mark_id or nil)
    if same and spec.mark_id==old.mark_id then spec.routes=old.routes
    elseif old then assert(not readonly,'route_isolation_failed');M.clear(slot,deadline);old=nil;rules=check_policy() end
    local present=false
    for line in rules:gmatch('[^\n]+')do
        if tonumber(line:match('^(%d+):'))==spec.pref then
            assert(not present and old and owned(line,spec),'route_priority_conflict');present=true
        end
    end
    local found,rows=table_routes(spec,old~=nil)
    local missing={}
    for _,rule in ipairs(extra(spec))do
        local present_rule=false
        for line in rules:gmatch('[^\n]+')do if tonumber(line:match('^(%d+):'))==rule.pref then
            assert(old and extra_owned(line,rule)and not present_rule,'route_priority_conflict');present_rule=true
        end end
        if not present_rule then missing[#missing+1]=rule end
    end
    -- Reuse one policy snapshot until the first mutation. Always perform
    -- both effective lookups, even when the manifest matches the kernel.
    local verified=rules
    local repair=#missing>0 or not(old and present and found.guard and found.default and found.subnet and found.gateway)
    assert(not readonly or (not repair and U.equal(old,spec)),'route_isolation_failed')
    if repair then
        U.write(path(slot),spec)
        -- Terminal RPDB rules also protect against a complete table deletion.
        table.sort(missing,function(a,b)return a.pref>b.pref end)
        for _,rule in ipairs(missing)do assert(ip(rule_args('add',rule)),'route_install_failed')end
        if not(old and present and found.guard and found.default and found.subnet and found.gateway)then
            local function apply(args)local success=ip(args);assert(success,"route_install_failed")end
            apply({"route","replace","unreachable","default","table",spec.table,"metric","32767"})
            apply({"route","replace",spec.subnet,"dev",link.device,"scope","link","src",link.ip,"table",spec.table})
            apply({"route","replace",link.gateway.."/32","dev",link.device,"scope","link","table",spec.table})
            apply({"route","replace","default","via",link.gateway,"dev",link.device,"src",link.ip,"table",spec.table,"metric","1"})
            if not present then apply({"rule","add","pref",spec.pref,"from",link.ip.."/32","lookup",spec.table})end
        end
        found,rows=table_routes(spec,true)
        assert(found.guard and found.default and found.subnet and found.gateway,'route_isolation_failed')
        verified=read_rules()
    end
    local source_count=0
    for line in verified:gmatch('[^\n]+')do if tonumber(line:match('^(%d+):'))==spec.pref then assert(owned(line,spec),'route_isolation_failed');source_count=source_count+1 end end
    assert(source_count==1,'route_isolation_failed')
    for _,rule in ipairs(extra(spec))do
        local count=0
        for line in verified:gmatch('[^\n]+')do if tonumber(line:match('^(%d+):'))==rule.pref then assert(extra_owned(line,rule),'route_isolation_failed');count=count+1 end end
        assert(count==1,'route_isolation_failed')
    end
    local ok,route=ip({"route","get","203.0.113.1","from",link.ip})
    assert(ok and(route..' '):find(' dev '..link.device..' ',1,true)and(route..' '):find(' table '..spec.table..' ',1,true),"route_isolation_failed")
    if spec.mark_id then
        local marked,out=ip({'route','get','203.0.113.1','mark',U.mark(spec.mark_id)})
        assert(marked and(out..' '):find(' dev '..link.device..' ',1,true)and(out..' '):find(' table '..spec.table..' ',1,true),'route_mark_isolation_failed')
    end
    spec.routes=rows
    if not readonly and (repair or not U.equal(old,spec)) then U.write(path(slot),spec) end
    return true
end
function M.verify(slot,link,until_time)return M.install(slot,link,until_time)end
function M.cleanup()for slot=1,10 do M.clear(slot)end end
M.check_policy=check_policy
M.mark=mark
return M
end
local routes=instance(require("campus.process"),false)
function routes.readonly(slot,link,run)
    -- Private deadline and process adapter per concurrent probe.
    return instance(run and {ok=run} or require('campus.process'),true).install(slot,link)
end
return routes
