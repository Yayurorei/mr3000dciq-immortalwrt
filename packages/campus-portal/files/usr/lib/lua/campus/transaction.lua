-- 事务授权和回滚均按实际操作列表确定是否触及无线配置。
local U=require("campus.util")
local S=require("campus.system")
local C=require("campus.config")
local Plan=require("campus.plan")
local P=require("campus.process")
local n=require("nixio")
local F=require("campus.forwarding")
local M={}
M.path="/etc/campus-portal/journal.json"
local preview_path="/var/run/campus-portal/preview.json"
local function boot()return U.read("/proc/sys/kernel/random/boot_id",128)end
function M.lock(fn)
    U.mkdir("/var/run/campus-portal");U.mkdir("/etc/campus-portal")
    local f=assert(n.open("/var/run/campus-portal/transaction.lock","a","600"))
    assert(f:lock("tlock"),"transaction_busy")
    local ok,value=pcall(fn);f:close();if not ok then error(value,0)end;return value
end
function M.journal()return U.load(M.path)end
function M.pending_changes()
    local f=require("nixio.fs")
    local function changed(dir)
        local entries=f.dir(dir);if not entries then return false end
        for name in entries do local st=f.stat(dir.."/"..name);if st and st.type=="reg" and st.size>0 then return true end end
        return false
    end
    if changed("/tmp/.uci")then return true end
    for _,base in ipairs({"/var/run/rpcd","/tmp/rpcd"})do
        local sub=f.dir(base)
        if sub then for entry in sub do
            if (entry:match("^uci") or entry=="snapshot-files") and changed(base.."/"..entry)then return true end
        end end
    end
    return false
end
local function destroy(bus,sid)if sid then bus:call("session","destroy",{ubus_rpc_session=sid})end end
function M.save(bus,input)
    assert(not (M.journal() or {}).pending,"confirmation_pending")
    local old=C.load(bus);local cfg=C.validate(input,old,false);local sid=S.session(bus)
    local ok,err=pcall(function()
        local current=S.uci(bus,sid,"get",{config="campus_portal"}).values
        local desired=C.sections(cfg);local ops={}
        for id,s in pairs(current)do if not desired[id]then ops[#ops+1]={kind="section",config="campus_portal",section=id}end end
        local order={"main"};for _,a in ipairs(cfg.accounts)do order[#order+1]=a.id end;for _,o in ipairs(cfg.outlets)do order[#order+1]=o.id end
        for _,p in ipairs(cfg.pins)do order[#order+1]=p.id end
        for _,id in ipairs(order)do ops[#ops+1]={kind="section",config="campus_portal",section=id,after=desired[id]}end
        S.stage(bus,sid,ops);S.uci(bus,sid,"commit",{config="campus_portal"})
        require("nixio.fs").chmod("/etc/config/campus_portal","600")
    end)
    destroy(bus,sid);if not ok then error(err,0)end
    return {ok=true,config=C.public(cfg)}
end
function M.preview(bus)
    local journal=M.journal()
    assert(not (journal and journal.pending),"confirmation_pending")
    assert(not M.pending_changes(),"other_changes_pending")
    local cfg=C.load(bus);cfg=C.validate(cfg,cfg,true)
    local snapshot=S.snapshot(bus,nil,S.manages_wireless(journal and journal.operations));local caps=S.capabilities(bus,snapshot)
    local plan=Plan.build(cfg,snapshot,caps,journal)
    -- The enable bit is part of the rollback, rather than an out-of-band service action.
    local old_enable=snapshot.campus_portal.main.enabled or "0"
    local before=old_enable
    for _,op in ipairs(journal and journal.operations or {})do
        if op.config=="campus_portal" and op.option=="enabled" then before=op.before end
    end
    local found=false
    for _,op in ipairs(plan.operations)do if op.config=="campus_portal" and op.option=="enabled"then found=true end end
    if not found then plan.operations[#plan.operations+1]={kind="field",config="campus_portal",section="main",option="enabled",before=before,current=old_enable,after="1"}end
    plan.config.global.enabled="1"
    local token=U.token()
    U.write(preview_path,{token=token,created=U.now(),boot=boot(),snapshot=snapshot,draft=C.load(bus),plan=plan})
    local changes={}
    for _,op in ipairs(plan.operations)do
        if not U.equal(op.current,op.after)then changes[#changes+1]=U.redact({kind=op.kind,config=op.config,section=op.section,option=op.option,path=op.path,
            before=op.current,after=op.after})end
    end
    if journal and not U.equal(journal.applied_config,plan.config)then changes[#changes+1]={kind="service",config="campus_portal",before=C.public(journal.applied_config),after=C.public(plan.config)}end
    return {token=token,changes=changes,warnings=plan.warnings,timeout=90}
end
local function begin(bus,plan,previous,intent,conflicts)
    assert(P.ok({"/etc/init.d/campus-portal","stop"},"",45),'daemon_stop_failed')
    local sid=S.session(bus,plan.operations)
    local journal={pending=true,active=true,intent=intent,conflicts=conflicts or {},sid=sid,
        token=U.token(),boot=boot(),deadline=U.now()+90,operations=plan.operations,
        applied_config=plan.config,previous=previous}
    if previous and intent=='enable'then
        journal.auth_required={}
        local old={};for _,o in ipairs(previous.applied_config.outlets)do old[o.id]=o end
        for _,o in ipairs(plan.config.outlets)do if o.enabled=='1'and
            ((previous.auth_required or{})[o.id]or not U.equal(C.authentication(previous.applied_config,old[o.id]),C.authentication(plan.config,o)))then
            journal.auth_required[o.id]=true
        end end
    end
    U.write(M.path,journal) -- durable recovery record precedes the first mutation
    local ok,err=pcall(function()
        assert(P.ok({"/etc/init.d/campus-portal","enable"},"",5),'daemon_boot_enable_failed')
        local touched=S.stage(bus,sid,plan.operations)
        journal.no_rpc=not next(touched);journal.touched=touched;U.write(M.path,journal)
        if not journal.no_rpc then S.uci(bus,sid,"apply",{rollback=true,timeout=90})end
        S.runtime(plan.operations,false)
        if intent=='disable'then F.cleanup()else F.initialize()end
        assert(P.ok({"/etc/init.d/campus-portal","start"},"",5),'daemon_start_failed')
        if not journal.no_rpc then S.reload(bus,touched.wireless==true)end
    end)
    if not ok then M.rollback(bus);error(err,0)end
    return {ok=true,confirmation=journal.token,timeout=90,conflicts=journal.conflicts}
end
function M.apply(bus,token)
    local preview=U.load(preview_path)
    assert(preview and preview.token==token and preview.boot==boot() and U.now()-preview.created<=120,"preview_expired")
    assert(not (M.journal() or {}).pending and not M.pending_changes(),"transaction_busy")
    assert(U.equal(C.load(bus),preview.draft) and U.equal(S.snapshot(bus,nil,preview.snapshot.wireless~=nil),preview.snapshot),"preview_stale")
    os.remove(preview_path)
    return begin(bus,preview.plan,M.journal(),"enable")
end
local function restore_pending(bus,journal,from_daemon)
    -- The supervisor passes true only after reaping all of its workers; its
    -- caller resumes a previous enabled journal after releasing daemon.lock.
    if not from_daemon then assert(P.ok({"/etc/init.d/campus-portal","stop"},"",45),'daemon_stop_failed')end
    if not journal.rollback_cleanup then
        bus:call("uci","rollback",{ubus_rpc_session=journal.sid})
        local snapshot=S.snapshot(bus,nil,S.manages_wireless(journal.operations));local ops={}
        for _,op in ipairs(journal.operations)do
            if U.equal(Plan.current(op,snapshot),op.after)then
                local x=U.copy(op);local prior=x.current;x.current=x.after;x.after=prior;ops[#ops+1]=x
            end
        end
        local sid=S.session(bus,ops)
        local touched=S.stage(bus,sid,ops,true)
        for config in pairs(touched)do S.uci(bus,sid,"commit",{config=config})end
        S.runtime(ops,false);destroy(bus,sid);destroy(bus,journal.sid)
        journal.rollback_cleanup=true;U.write(M.path,journal)
    end
    F.cleanup()
    if not journal.previous then
        if not journal.no_rpc then S.reload(bus,journal.touched and journal.touched.wireless==true)end
        assert(P.ok({"/etc/init.d/campus-portal","disable"},"",5),'daemon_boot_disable_failed')
        os.remove(M.path);return
    end
    U.write(M.path,journal.previous)
    if journal.previous and journal.previous.intent~='disable'then F.initialize()end
    if not journal.no_rpc then S.reload(bus,journal.touched and journal.touched.wireless==true)end
    if journal.previous and not from_daemon then P.ok({"/etc/init.d/campus-portal","start"},"",5)end
end
function M.rollback(bus)
    local journal=M.journal();assert(journal and journal.pending,"nothing_pending")
    restore_pending(bus,journal)
    return {ok=true,rolled_back=true}
end
function M.reconcile(bus,from_daemon)
    local journal=M.journal()
    if journal and journal.pending and (journal.rollback_cleanup or journal.boot~=boot() or U.now()>=journal.deadline)then
        restore_pending(bus,journal,from_daemon);return true
    end
    return false
end
function M.confirm(bus,token)
    local journal=M.journal()
    assert(journal and journal.pending and not journal.rollback_cleanup and journal.token==token and journal.boot==boot() and U.now()<journal.deadline,"confirmation_expired")
    if not journal.no_rpc then S.uci(bus,journal.sid,"confirm",{})end
    destroy(bus,journal.sid)
    journal.pending=nil;journal.sid=nil;journal.previous=nil;journal.token=nil;journal.deadline=nil
    if journal.intent=="disable" then
        assert(P.ok({"/etc/init.d/campus-portal","disable"},"",5),'daemon_boot_disable_failed')
        os.remove(M.path)
        U.write("/etc/campus-portal/restore-result.json",{conflicts=journal.conflicts})
        F.cleanup()
        P.ok({"/etc/init.d/campus-portal","stop"},"",45)
    else
        local operations={}
        for _,op in ipairs(journal.operations)do if not op.retired then op.current=nil;operations[#operations+1]=op end end
        journal.operations=operations;U.write(M.path,journal)
    end
    return {ok=true,conflicts=journal.conflicts}
end
function M.disable(bus)
    local journal=M.journal()
    if journal and journal.pending then return M.rollback(bus)end
    if not journal then return {ok=true,disabled=true}end
    local ops,conflicts=Plan.restore(journal.operations,S.snapshot(bus,nil,S.manages_wireless(journal.operations)))
    local cfg=U.copy(journal.applied_config);cfg.global.enabled="0"
    -- Never authenticate while restoring interfaces.
    P.ok({"/etc/init.d/campus-portal","stop"},"",45)
    return begin(bus,{operations=ops,config=cfg},journal,"disable",conflicts)
end
return M
