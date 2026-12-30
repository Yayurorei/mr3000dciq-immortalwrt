-- 每路 STA 独立计时，短暂上线或 DHCP 变更均不重置退避。
local M={}
local delays={30,60,120,240,300}

function M.ready(r,now)
    return not r.next_at or now>=r.next_at
end

function M.attempt(r,now)
    r.attempts=math.min((r.attempts or 0)+1,#delays)
    r.next_at=now+delays[r.attempts]
    r.stable_since=nil
end

function M.health(r,healthy,now)
    if not healthy then r.stable_since=nil;return end
    r.stable_since=r.stable_since or now
    if now-r.stable_since>=120 then r.attempts=0;r.next_at=nil end
end

return M
