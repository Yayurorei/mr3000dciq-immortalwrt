'use strict';

import { cursor } from 'uci';

const OWNER = 'luci-app-tailscale';
const ZONE = 'tailscale_ui';
const SECTIONS = {
	tailscale_ui: 'zone', ts_to_lan: 'forwarding', lan_to_ts: 'forwarding',
	ts_to_wan: 'forwarding', ts_to_cpwan: 'forwarding'
};

export const ACCESS = {
	ac_ts_to_lan: false, ac_lan_to_ts: false, ac_ts_to_wan: false, ac_masq: false
};

function enabled(section) {
	return !!section && index([ '1', 'yes', 'true', 'on' ], section.enabled ?? '1') >= 0;
}

function owns(section, name) {
	return section?.tailscale_ui_owner === OWNER && section['.type'] === SECTIONS[name];
}

function usesDevice(zone) {
	let devices = zone.device;
	return type(devices) == 'array' ? index(devices, 'tailscale0') >= 0
		: !!match(devices || '', /(^|[[:space:]])tailscale0([[:space:]]|$)/);
}

// 只认防火墙区域的逻辑名称，不能假定 UCI 段名或顺序。遇到同名段不接管。
function inspect(sections) {
	let zones = {}, conflict = false;
	for (let name, section in sections) {
		if (SECTIONS[name] && !owns(section, name))
			conflict = true;
		if (section['.type'] != 'zone')
			continue;
		if (name != ZONE && (section.name == ZONE || usesDevice(section)))
			conflict = true;
		if (enabled(section) && index([ 'lan', 'wan', 'cpwan' ], section.name) >= 0)
			zones[section.name] = true;
	}
	let wan = [];
	for (let dest in [ 'wan', 'cpwan' ])
		if (zones[dest])
			push(wan, dest);
	return { lan: !!zones.lan, wan: wan, conflict: conflict };
}

function forwards(sections, name, src, dest) {
	let rule = sections[name];
	return owns(rule, name) && enabled(rule) && rule.src === src && rule.dest === dest;
}

function activeZone(zone) {
	return owns(zone, ZONE) && enabled(zone) && zone.name === ZONE && usesDevice(zone);
}

// 部分出口缺少转发时不能显示为全部放行，另列已经放行的出口供排查。
export function firewallStatus(uci) {
	let sections = uci.get_all('firewall');
	let info = inspect(sections || {});
	let zone = sections?.tailscale_ui;
	let active = activeZone(zone);
	let allowed = [];
	for (let dest in info.wan)
		if (active && forwards(sections, 'ts_to_' + dest, ZONE, dest))
			push(allowed, dest);
	return {
		wan_zones: info.wan, allowed_wan_zones: allowed, firewall_conflict: info.conflict,
		access_control: {
			zone_active: active, masq: active && index([ '1', 'on', 'true', 'yes' ], zone.masq) >= 0,
			ts_to_lan: active && info.lan && forwards(sections, 'ts_to_lan', ZONE, 'lan'),
			lan_to_ts: active && info.lan && forwards(sections, 'lan_to_ts', 'lan', ZONE),
			ts_to_wan: length(allowed) > 0 && length(allowed) == length(info.wan)
		}
	};
}

function desired(args, wan) {
	let want = {};
	if (args.ac_ts_to_lan || args.ac_lan_to_ts || args.ac_ts_to_wan || args.ac_masq) {
		let masq = args.ac_masq ? '1' : '0';
		want.tailscale_ui = {
			name: ZONE, device: [ 'tailscale0' ], input: 'ACCEPT', output: 'ACCEPT',
			forward: 'ACCEPT', masq: masq, mtu_fix: masq
		};
	}
	if (args.ac_ts_to_lan)
		want.ts_to_lan = { src: ZONE, dest: 'lan' };
	if (args.ac_lan_to_ts)
		want.lan_to_ts = { src: 'lan', dest: ZONE };
	if (args.ac_ts_to_wan)
		for (let dest in wan)
			want['ts_to_' + dest] = { src: ZONE, dest: dest };
	return want;
}

function identical(section, options) {
	if (!section || !options)
		return !section && !options;
	for (let key, value in options) {
		if (key == 'device') {
			if (type(section.device) != 'array' || length(section.device) != 1 || section.device[0] != value[0])
				return false;
		}
		else if (section[key] !== value)
			return false;
	}
	for (let key in section)
		if (substr(key, 0, 1) != '.' && key != 'tailscale_ui_owner' && options[key] === null)
			return false;
	return true;
}

function failed(reason) {
	return { ok: false, error: reason };
}

// 校园网出口变化时只增删专属转发，不能借机提交用户待应用的防火墙修改。
export function syncCpwan() {
	let uci = cursor();
	let sections = uci.get_all('firewall');
	let pending = uci.changes('firewall');
	if (!sections || !pending)
		return failed('firewall_failed');
	let info = inspect(sections);
	if (length(pending.firewall ?? []) || info.conflict)
		return { ok: true, skipped: true };

	let id = 'ts_to_cpwan';
	let cpwan = index(info.wan, 'cpwan') >= 0;
	// 新出口尚未放行时，汇总状态会为假，授权须单独核对原有 WAN 规则。
	let authorized = activeZone(sections[ZONE]) && forwards(sections, 'ts_to_wan', ZONE, 'wan');
	if (cpwan && authorized && !sections[id]) {
		if (!uci.set('firewall', id, 'forwarding') ||
		    !uci.set('firewall', id, 'tailscale_ui_owner', OWNER) ||
		    !uci.set('firewall', id, 'src', ZONE) || !uci.set('firewall', id, 'dest', 'cpwan'))
			return failed('firewall_failed');
	}
	else if (!cpwan && owns(sections[id], id)) {
		if (!uci.delete('firewall', id))
			return failed('firewall_failed');
	}
	else
		return { ok: true, changed: false };

	if (!uci.commit('firewall'))
		return failed('firewall_failed');
	if (system([ '/etc/init.d/firewall', 'reload' ], 10000) !== 0)
		return failed('firewall_reload');
	return { ok: true, changed: true };
}

// 先完整检查所有权和目标区域，全部写入同一游标后再一次提交，避免误提交待应用的修改。
export function saveAccess(args) {
	for (let key in ACCESS)
		if (type(args[key]) != 'bool')
			return failed('invalid_access');

	let uci = cursor();
	let sections = uci.get_all('firewall');
	let pending = uci.changes('firewall');
	if (!sections || !pending)
		return failed('firewall_failed');
	if (length(pending.firewall || []))
		return failed('firewall_pending');
	let info = inspect(sections);
	if (info.conflict)
		return failed('firewall_conflict');
	if ((args.ac_ts_to_lan || args.ac_lan_to_ts) && !info.lan)
		return failed('missing_lan');
	if (args.ac_ts_to_wan && !length(info.wan))
		return failed('missing_wan');

	let want = desired(args, info.wan);
	let changed = false;
	for (let name, kind in SECTIONS) {
		let options = want[name];
		if (identical(sections[name], options))
			continue;
		changed = true;
		if (sections[name] && (!owns(sections[name], name) || !uci.delete('firewall', name)))
			return failed('firewall_failed');
		if (!options)
			continue;
		if (!uci.set('firewall', name, kind) || !uci.set('firewall', name, 'tailscale_ui_owner', OWNER))
			return failed('firewall_failed');
		for (let key, value in options)
			if (!uci.set('firewall', name, key, value))
				return failed('firewall_failed');
	}
	if (changed && !uci.commit('firewall'))
		return failed('firewall_failed');
	// 重载失败时允许用相同设置再次保存，避免重复写入闪存。
	if (system([ '/etc/init.d/firewall', 'reload' ], 10000) !== 0)
		return failed('firewall_reload');
	return { ok: true, changed: changed };
}
