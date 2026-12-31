import { access } from 'fs';
import { cursor } from 'uci';
import { invalid_option } from 'easytier.validate';

const ZONE = 'easytier_ui';
const OWNER = 'luci-app-easytier';
const IDS = [ZONE, 'et_to_lan', 'lan_to_et', 'et_to_wan', 'et_to_cpwan'];

function owned(id, section) {
	return section?.easytier_ui_owner === OWNER &&
		section['.type'] == (id == ZONE ? 'zone' : 'forwarding');
}

// 仅查询其他区域的名称及局域网成员，不接管已有同名区域。
export function read_firewall(uci) {
	let state = { sections: {}, lan: [], cpwan: false, duplicate: false };
	let result = uci.foreach('firewall', null, (section) => {
		let id = section['.name'];
		if (index(IDS, id) >= 0)
			state.sections[id] = section;
		if (section['.type'] != 'zone')
			return;
		if (section.name == ZONE && id != ZONE)
			state.duplicate = true;
		if (section.enabled == '0')
			return;
		if (section.name == 'cpwan')
			state.cpwan = true;
		if (section.name == 'lan' && section.network)
			state.lan = type(section.network) == 'array' ? section.network : split(section.network, /[[:space:]]+/);
	});
	state.available = result != null;
	if (!length(state.lan))
		state.lan = ['lan'];
	return state;
}

function forwarding(src, dest) {
	return { '.type': 'forwarding', easytier_ui_owner: OWNER, src, dest };
}

function desired(cfg, cpwan) {
	let sections = {};
	if (cfg.ac_et_to_lan == '1')
		sections.et_to_lan = forwarding(ZONE, 'lan');
	if (cfg.ac_lan_to_et == '1')
		sections.lan_to_et = forwarding('lan', ZONE);
	if (cfg.ac_et_to_wan == '1') {
		sections.et_to_wan = forwarding(ZONE, 'wan');
		if (cpwan)
			sections.et_to_cpwan = forwarding(ZONE, 'cpwan');
	}
	if (length(keys(sections)) || cfg.ac_masq == '1')
		sections[ZONE] = {
			'.type': 'zone', easytier_ui_owner: OWNER, name: ZONE,
			device: [cfg.dev_name || 'easytier0'],
			input: 'REJECT', output: 'ACCEPT', forward: 'REJECT',
			masq: cfg.ac_masq, mtu_fix: cfg.ac_masq
		};
	return sections;
}

// 按实际托管段报告状态，避免把未生效的勾选项显示为已放行。
export function access_status(state, dev) {
	let rules = state.sections;
	let zone = rules[ZONE];
	let active = !state.duplicate && owned(ZONE, zone) && zone.name == ZONE &&
		zone.enabled != '0' && type(zone.device) == 'array' &&
		length(zone.device) == 1 && zone.device[0] === dev;
	function enabled(id, src, dest) {
		let rule = rules[id];
		return active && owned(id, rule) && rule.enabled != '0' && rule.src == src && rule.dest == dest;
	}
	return {
		zone_active: !!active,
		et_to_lan: !!enabled('et_to_lan', ZONE, 'lan'),
		lan_to_et: !!enabled('lan_to_et', 'lan', ZONE),
		et_to_wan: !!(enabled('et_to_wan', ZONE, 'wan') &&
			(!state.cpwan || enabled('et_to_cpwan', ZONE, 'cpwan'))),
		masq: !!(active && zone.masq == '1' && zone.mtu_fix == '1')
	};
}

function same_section(a, b) {
	if (!a || !b)
		return !a && !b;
	for (let key, value in b) {
		if (key == 'device') {
			if (type(a.device) != 'array' || length(a.device) != 1 || a.device[0] !== value[0])
				return false;
		}
		else if (a[key] !== value)
			return false;
	}
	for (let key in keys(a))
		if (substr(key, 0, 1) != '.' && !(key in b))
			return false;
	return true;
}

// 仅替换发生变化的专属段。先完成全部冲突检查，避免半途覆盖用户规则。
function replace_sections(uci, ids, before, after) {
	for (let id in ids) {
		if (before[id] && !uci.delete('firewall', id))
			return false;
		let section = after[id];
		if (!section)
			continue;
		if (!uci.set('firewall', id, section['.type']))
			return false;
		for (let key, value in section)
			if (substr(key, 0, 1) != '.' && !uci.set('firewall', id, key, value))
				return false;
	}
	return uci.commit('firewall');
}

function reload() {
	try {
		return system(['/etc/init.d/firewall', 'reload'], 10000) === 0;
	}
	catch (e) {
		return false;
	}
}

// 只同步校园网出口，不覆盖同名用户规则，也不提交其他待应用的防火墙修改。
export function sync_cpwan() {
	let uci = cursor();
	let state = read_firewall(uci);
	let pending = uci.changes('firewall');
	if (!state.available || !pending)
		return { ok: false, error: 'firewall' };
	if (length(pending.firewall ?? []) || state.duplicate)
		return { ok: true, skipped: true };
	for (let name, section in state.sections)
		if (!owned(name, section))
			return { ok: true, skipped: true };

	let id = 'et_to_cpwan';
	let wanted = {};
	if (state.cpwan && !state.sections[id]) {
		let cfg = uci.get_all('easytier', 'main');
		if (cfg?.ac_et_to_wan !== '1' || !access_status(state, cfg.dev_name || 'easytier0').zone_active)
			return { ok: true, changed: false };
		wanted[id] = forwarding(ZONE, 'cpwan');
	}
	else if (state.cpwan || !state.sections[id])
		return { ok: true, changed: false };

	// 出口消失时即使服务配置已删除，也要清理遗留的托管转发。
	if (!replace_sections(uci, [id], state.sections, wanted))
		return { ok: false, error: 'firewall' };
	if (!reload())
		return { ok: false, error: 'firewall_reload' };
	return { ok: true, changed: true };
}

// 先应用防火墙，再提交组网配置。重载或提交失败时只回退本次变动的段。
export function apply_firewall(uci, cfg, commit_config) {
	let state = read_firewall(uci);
	let wanted = desired(cfg, state.cpwan);
	let changed = [];
	if (wanted[ZONE]) {
		if (!state.available)
			return 'firewall';
		if (state.duplicate)
			return 'firewall_conflict';
		// 禁止误把已有物理网卡或回环口划进虚拟网络区域。
		let dev = wanted[ZONE].device[0];
		let path = '/sys/class/net/' + dev;
		if (invalid_option('dev_name', dev) || dev == 'lo' || (access(path) && !access(path + '/tun_flags')))
			return 'firewall_conflict';
	}
	for (let id in IDS) {
		let old = state.sections[id];
		if (old && !owned(id, old)) {
			if (wanted[id])
				return 'firewall_conflict';
			continue;
		}
		if (!same_section(old, wanted[id]))
			push(changed, id);
	}
	if (!length(changed))
		return commit_config() ? null : 'uci';

	// 不把其他进程尚未提交的防火墙修改一并提交。
	let pending = uci.changes('firewall');
	if (!pending || length(pending.firewall ?? []))
		return 'firewall_conflict';
	if (!replace_sections(uci, changed, state.sections, wanted))
		return 'firewall';
	let error = !reload() ? 'firewall_reload' : (!commit_config() ? 'uci' : null);
	if (error && (!replace_sections(uci, changed, wanted, state.sections) || !reload()))
		return 'firewall';
	return error;
}
