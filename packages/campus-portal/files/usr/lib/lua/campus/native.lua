-- LuCI 以自己的会话暂存配置，切换模式时只移除带有本插件归属标记的旧设备。
local U = require('campus.util')
local C = require('campus.config')
local P = require('campus.plan')
local S = require('campus.system')
local M = {}
local json = require('campus.json')
local owner = 'campus-portal'
local offload_options = { flow_offloading = true, flow_offloading_hw = true }

local function managed_name(config, name)
    if config == 'network' or config == 'wireless' then return name:match('^cp_[a-z][a-z0-9_]*$') ~= nil end
    return name == 'cp_zone' or name == 'cp_forward' or name == 'cp_include'
end

local function legacy_equal(op, actual)
    if U.equal(actual, op.after) then return true end
    -- Older versions generated bridge-mode MACVLANs. Accept that one known
    -- difference only after every other field in the legacy group matches.
    if op.config == 'network' and op.section:match('^cp_dev%d+$') and actual and
        op.after.type == 'macvlan' and op.after.mode == 'private' and actual.mode == 'bridge' then
        local prior = U.copy(op.after)
        prior.mode = 'bridge'
        return U.equal(actual, prior)
    end
    return false
end

local function owned_sections(snapshot, old)
    local owned = {}
    for _, config in ipairs({'network', 'firewall', 'wireless'}) do
        for name, section in pairs(snapshot[config] or {}) do
            if managed_name(config, name) and section.campus_portal_owner == owner then
                owned[config .. ':' .. name] = { config=config, section=name, kind='section' }
            end
        end
    end

    -- A v1 install had no ownership marker. Adopt only an intact group whose
    -- device, interface, zone and forwarding settings match its saved config.
    if next(owned) or not snapshot.firewall.cp_zone or not snapshot.firewall.cp_forward then return owned end
    -- v8 allowed unapplied outlet edits in UCI. Reconstruct only the
    -- previously committed group, retaining all checks against live sections.
    local journal = require('campus.transaction').journal()
    if journal and journal.active and not journal.pending and journal.intent ~= 'disable'
        and type(journal.applied_config) == 'table' and type(journal.applied_config.global) == 'table' then
        old = journal.applied_config
    end
    local ok, legacy = pcall(P.desired, old, snapshot, {ready=true, parents={[old.global.parent]=true}})
    if not ok then return owned end
    for key, op in pairs(legacy) do
        local actual = P.current(op, snapshot)
        if key == 'firewall:cp_include' then
            if actual and not U.equal(actual, op.after) then return owned end
        elseif not legacy_equal(op, actual) then
            return owned
        end
    end
    for key, op in pairs(legacy) do
        if P.current(op, snapshot) then owned[key] = op end
    end
    return owned
end

local function add_change(changes, snapshot, op)
    op.current = P.current(op, snapshot)
    local current = op.current
    if op.kind == 'section' then
        -- UCI drops empty option values on commit. Compare and stage the
        -- persisted form so an unchanged page does not keep creating changes.
        current = U.copy(current)
        for _, section in pairs({current=current, after=op.after}) do
            for option, value in pairs(section) do if value == '' then section[option] = nil end end
        end
    end
    if not U.equal(current, op.after) then changes[#changes + 1] = op end
end

function M.plan(input, snapshot, caps)
    local configs = snapshot.campus_portal
    local old = C.from_sections(configs,caps.parents)
    if input.global.enabled == nil then input.global.enabled = old.global.enabled end
    assert(input.global.enabled == '0' or input.global.enabled == '1', 'invalid_enabled')
    local enabled = input.global.enabled == '1'
    local cfg = C.validate(input, old, enabled)
    cfg.global.enabled = input.global.enabled
    local owned = owned_sections(snapshot, old)
    local desired, shared = {}, {}
    if enabled then desired, shared = P.desired(cfg, snapshot, caps) end
    local changes, conflicts = {}, {}
    for key, op in pairs(desired) do
        assert(owned[key] or not P.current(op, snapshot), 'object_conflict')
        op.after.campus_portal_owner = owner
        add_change(changes, snapshot, op)
        owned[key] = nil
    end
    for _, op in pairs(owned) do
        add_change(changes, snapshot, {kind='section', config=op.config, section=op.section})
    end

    local main = configs.main or {}
    local backups = U.decode(main.managed_offload) or {}
    local kept = {}
    for key, entry in pairs(backups) do
        if type(entry) == 'table' and offload_options[entry.option] and
            type(entry.section) == 'string' and type(entry.before) == 'string' and
            key == 'firewall:' .. entry.section .. ':' .. entry.option then
            local section = snapshot.firewall[entry.section]
            if section and section['.type'] == 'defaults' and section[entry.option] == '0' then
                if shared[key] then
                    kept[key] = entry
                else
                    add_change(changes, snapshot, {kind='field', config='firewall',
                        section=entry.section, option=entry.option, after=entry.before})
                end
            else
                conflicts[#conflicts + 1] = {config='firewall', section=entry.section, option=entry.option}
                -- Preserve the administrator's change when disabling.
            end
        end
    end
    for key, op in pairs(shared) do
        local original = P.current(op, snapshot)
        if original ~= '0' and not kept[key] then
            kept[key] = {section=op.section, option=op.option, before=original}
        end
        add_change(changes, snapshot, op)
    end

    table.sort(changes, function(a, b)
        return (a.config .. a.section .. (a.option or '')) < (b.config .. b.section .. (b.option or ''))
    end)
    local sections = C.sections(cfg)
    if next(kept) then
        sections.main.managed_offload = U.equal(kept, backups) and main.managed_offload or json.encode(kept)
    end
    for id, section in pairs(configs) do
        local typ = section['.type']
        if not sections[id] and (typ == 'account' or typ == 'outlet' or typ == 'pin') then
            add_change(changes, snapshot, {kind='section', config='campus_portal', section=id})
        end
    end
    local order = {'main'}
    for _, account in ipairs(cfg.accounts) do order[#order+1] = account.id end
    for _, outlet in ipairs(cfg.outlets) do order[#order+1] = outlet.id end
    for _, pin in ipairs(cfg.pins) do order[#order+1] = pin.id end
    for _, id in ipairs(order) do
        local existing = configs[id]
        assert(not existing or existing['.type'] == sections[id]['.type'], 'object_conflict')
        add_change(changes, snapshot, {kind='section', config='campus_portal', section=id, after=sections[id]})
    end
    -- UCI 默认追加新节，插入出口后重新对齐槽位顺序。
    local positions,expected={},{}
    for _,o in ipairs(cfg.outlets) do
        if configs[o.id] then positions[#positions+1]=o.id end
        expected[#expected+1]=o.id
    end
    table.sort(positions,function(a,b)
        local ai,bi=configs[a]['.index'] or 0,configs[b]['.index'] or 0
        if ai==bi then return a<b end
        return ai<bi
    end)
    for _,id in ipairs(expected) do if not configs[id] then positions[#positions+1]=id end end
    if not U.equal(positions,expected) then
        changes[#changes+1]={kind='order',config='campus_portal',current=positions,after=expected}
    end
    return {config=cfg, operations=changes, conflicts=conflicts}
end

function M.request(bus, sid, input, stage, prepare_wireless)
    assert(type(sid) == 'string' and #sid == 32 and sid:match('^%x+$') and not sid:match('^0+$'), 'session_failed')
    assert(type(input) == 'table' and type(input.global) == 'table', 'invalid_config')
    local snapshot = S.snapshot(bus, sid, U.wireless(input))
    local caps=S.capabilities(bus,snapshot,input)
    local changes = M.plan(input, snapshot, caps)
    if stage then
        S.stage_native(bus, sid, changes.operations)
        local changed=S.manages_wireless(changes.operations)
        -- LuCI 原生应用不经过 system.reload。兼顾先暂存再点击保存并应用的情况。
        if prepare_wireless and not changed then
            local ok,r=pcall(S.uci,bus,sid,'changes',{config='wireless'})
            local pending=ok and r.changes or {}
            for _,op in ipairs(pending.wireless or pending) do
                if type(op[2])=='string' and managed_name('wireless',op[2]) then changed=true;break end
            end
        end
        if prepare_wireless and changed then S.release_wireless(bus) end
        return {config=C.public(changes.config),conflicts=changes.conflicts,wireless_changed=changed}
    end
    local preview = {}
    for _, op in ipairs(changes.operations) do
        if op.config ~= 'campus_portal' then preview[#preview+1] = U.redact(op) end
    end
    local warnings={}
    if not caps.conntrack then warnings[#warnings+1]='udp_pin_fast_failover_degraded' end
    return {config=C.public(changes.config),changes=preview,warnings=warnings}
end
return M
