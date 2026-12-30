-- 只有链路具备探测条件时，才累计全网故障时间和重启预算。
-- The reboot budget survives daemon/router restarts. All durations use boot
-- uptime: an unsynchronised wall clock can never shorten the reboot cooldown.
local U=require('campus.util')
local M={path='/etc/campus-portal/outage.json'}
local function number(v)return type(v)=='number'and v>=0 and v<1e12 end
function M.new(options)
    local o=options or{}
    local self={reboot_enabled=o.auto_reboot=='1',operators={},now=o.now or U.now,boot=o.boot or U.read('/proc/sys/kernel/random/boot_id',128)or'unknown',
        save=o.save or function(v)U.write(M.path,v)end,event=o.event or function()end,
        reboot=o.reboot or function()
            if os.getenv('CAMPUS_TEST')then return false end
            return require('campus.process').ok({'/sbin/reboot'},'',5)
        end,seen={},rounds=0}
    local record=(o.load or function()
        local raw=U.read(M.path)
        if raw~=nil then return U.decode(raw)or false end
    end)()
    if record~=nil then
        -- Corrupt/old records consume the budget conservatively until stable
        -- health and a full boot-hour establish a safe new baseline.
        if type(record)=='table'and type(record.used)=='boolean'and type(record.boot)=='string'and number(record.at)then
            self.record={used=record.used,boot=record.boot,at=record.at}
        else self.record={used=true,boot='unknown',at=0}end
    else self.record={used=false,boot=self.boot,at=0};self.fresh=true end
    return setmetatable(self,{__index=M})
end
function M:cooldown(now)
    if self.fresh then return 0 end
    local elapsed=self.record.boot==self.boot and now-self.record.at or now
    -- Uptime going backwards (including a missing boot ID) cannot earn time.
    if self.boot=='unknown'or elapsed<0 then elapsed=0 end
    return math.max(0,3600-elapsed)
end
function M:complete(id)
    if not self.active or not self.ids[id]then return end
    self.seen[id]=true
    for outlet in pairs(self.ids)do if not self.seen[outlet]then return end end
    self.rounds=self.rounds+1;self.seen={}
    self.event('outage_round',{rounds=self.rounds})
end
function M:update(context)
    local now=self.now();self.context=context
    local eligible=context.enabled and context.configured and not context.pending and not context.isolated and context.carrier and not context.unknown
    self.blocked=not context.enabled and'disabled'or not context.configured and'unconfigured'or context.pending and'transaction_pending'
        or context.isolated and'isolated_test'or not context.carrier and'physical_link_down'or context.unknown and'health_unconfirmed'or nil
    local healthy=eligible and context.healthy
    if healthy then
        if not self.stable_since then self.stable_since=now end
        if self.record.used and not self.rearm_attempted and now-self.stable_since>=600 and self:cooldown(now)==0 then
            self.rearm_attempted=true
            local next_record={used=false,boot=self.record.boot,at=self.record.at}
            local ok,result=pcall(self.save,next_record)
            if ok and result~=false then self.record=next_record;self.event('outage_rearmed')else self.event('outage_persist_failed')end
        end
    else self.stable_since=nil;self.rearm_attempted=nil end
    if not eligible or healthy then
        if self.active then self.event(healthy and'outage_recovered'or'outage_suspended')end
        self.active=false;self.since=nil;self.rounds=0;self.seen={};self.ids=nil
        return
    end
    if not self.active then
        self.active=true;self.since=now;self.rounds=0;self.seen={};self.ids={}
        for _,id in ipairs(context.outlets or{})do self.ids[id]=true end
        if not next(self.ids)then self.active=false;return end
        self.event('outage_started')
    end
    if self.reboot_enabled and now-self.since>=300 and self.rounds>=3 and not self.record.used and self:cooldown(now)==0 then
        -- Commit the budget before invoking reboot, including command failure.
        local next_record={used=true,boot=self.boot,at=now}
        local ok,result=pcall(self.save,next_record)
        if ok and result~=false then
            self.record=next_record;self.fresh=false;self.event('outage_reboot')
            local called,result=pcall(self.reboot)
            if not called or not result then self.event('outage_reboot_failed')end
        else
            -- A failed persistent write cannot permit reboot; avoid hammering
            -- flash on every scheduler tick while still allowing recovery.
            self.record.used=true;self.event('outage_persist_failed')
        end
    end
end
function M:arbitrate(entries,context)
    local groups,ids,total,failed,healthy={}, {},0,0,false
    -- 无线模式没有公共物理上游。至少一路 STA 关联且通过校验才有探测依据。
    if context.wireless then context.carrier=false end
    for _,e in ipairs(entries) do
        local s=e.state
        if context.wireless and e.wifi and e.wifi.associated and not e.wifi_error
            and e.link and e.link.valid then context.carrier=true end
        local op=e.account.operator
        local g=groups[op] or {total=0,healthy=0,outage=false,failed=0}
        groups[op]=g
        g.total=g.total+1
        if s.reachable and s.online then g.healthy=g.healthy+1;healthy=true end
        if s.detected then g.failed=g.failed+1;failed=failed+1 end
        ids[#ids+1]=s.id
        total=total+1
    end
    for _,g in pairs(groups) do g.outage=g.total>1 and g.failed==g.total;g.failed=nil end
    self.operators=groups
    self.shared_outage=total>1 and failed==total
    context.healthy=healthy;context.unknown=not healthy and failed<total;context.outlets=ids
    self:update(context)
end
function M:status()
    local now=self.now()
    return{operators=self.operators,shared_outage=self.shared_outage or false,reboot_enabled=self.reboot_enabled,active=self.active or false,blocked=self.blocked,rounds=self.rounds,outage_seconds=self.since and math.max(0,now-self.since)or 0,
        reboot_used=self.record.used,cooldown_seconds=self:cooldown(now),
        stable_seconds=self.stable_since and math.max(0,now-self.stable_since)or 0,
        required_rounds=3,required_seconds=300,stable_required=600}
end
return M
