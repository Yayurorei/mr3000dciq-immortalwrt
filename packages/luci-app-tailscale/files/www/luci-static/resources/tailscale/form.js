'use strict';
'require baseclass';
'require form';
'require ui';
'require tailscale.status as S';

function toFlag(value, fallback) {
	if (value === undefined || value === null)
		return fallback ? '1' : '0';
	return (value === true || value === 1 || value === '1') ? '1' : '0';
}

function fromFlag(value) {
	return value === true || value === 1 || value === '1';
}

// ---------- 前端校验（与后端 rpcd ucode 校验规则保持一致） ----------

function parseIPv4(ip) {
	if (!/^[0-9]{1,3}(\.[0-9]{1,3}){3}$/.test(ip))
		return null;
	const parts = ip.split('.');
	const bytes = [];
	for (let i = 0; i < 4; i++) {
		if (parts[i].length > 1 && parts[i][0] === '0')
			return null;
		const n = Number(parts[i]);
		if (n < 0 || n > 255)
			return null;
		bytes.push(n);
	}
	return bytes;
}

function parseIPv6(ip) {
	if (!ip || ip.indexOf(':') < 0)
		return null;
	const doubleIdx = ip.indexOf('::');
	if (doubleIdx !== ip.lastIndexOf('::'))
		return null;

	const halves = doubleIdx >= 0 ? [ ip.slice(0, doubleIdx), ip.slice(doubleIdx + 2) ] : [ ip ];
	const groups = [];

	function parseHalf(part) {
		if (!part) return [];
		const items = part.split(':');
		const out = [];
		for (let i = 0; i < items.length; i++) {
			const item = items[i];
			if (i === items.length - 1 && item.indexOf('.') >= 0) {
				const v4 = parseIPv4(item);
				if (!v4) return null;
				out.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
			} else {
				if (!/^[0-9a-fA-F]{1,4}$/.test(item))
					return null;
				out.push(parseInt(item, 16));
			}
		}
		return out;
	}

	const left = parseHalf(halves[0]);
	if (!left) return null;
	if (doubleIdx >= 0) {
		const right = parseHalf(halves[1]);
		if (!right) return null;
		const fill = 8 - left.length - right.length;
		if (fill < 1) return null;
		groups.push(...left, ...new Array(fill).fill(0), ...right);
	} else {
		if (left.length !== 8) return null;
		groups.push(...left);
	}

	const bytes = [];
	for (const g of groups) {
		bytes.push((g >> 8) & 0xff, g & 0xff);
	}
	return bytes;
}

function parseIP(ip) {
	return parseIPv4(ip) || parseIPv6(ip);
}

function validLabel(label) {
	return label.length > 0 && label.length <= 63 &&
		/^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?$/.test(label);
}

function validHost(host) {
	if (parseIP(host))
		return true;
	if (!host || host.length > 253 || /^[0-9.]+$/.test(host))
		return false;
	return host.split('.').every(validLabel);
}

function validCIDR(cidr) {
	const pair = cidr.split('/');
	if (pair.length !== 2 || !/^(0|[1-9][0-9]{0,2})$/.test(pair[1]))
		return false;
	const bytes = parseIP(pair[0]);
	let bits = parseInt(pair[1], 10);
	if (!bytes || bits > bytes.length * 8)
		return false;
	for (const byte of bytes) {
		if (bits < 8 && (byte & (255 >> bits)))
			return false;
		bits = bits >= 8 ? bits - 8 : 0;
	}
	return true;
}

function validServer(url) {
	if (url.length > 1024 || !/^https?:\/\//.test(url))
		return false;
	try {
		const parsed = new URL(url);
		if (parsed.username || parsed.password || parsed.search || parsed.hash)
			return false;
		const rest = url.slice(url.indexOf('://') + 3);
		const parts = rest.split('/');
		const authority = parts.shift();
		for (const part of parts) {
			if (part === '.' || part === '..' || !/^[A-Za-z0-9._~-]*$/.test(part))
				return false;
		}
		if (authority.startsWith('[')) {
			const end = authority.indexOf(']');
			if (end < 0 || !parseIPv6(authority.slice(1, end)))
				return false;
			if (end === authority.length - 1)
				return true;
			if (authority[end + 1] !== ':')
				return false;
			const port = authority.slice(end + 2);
			return /^[0-9]{1,5}$/.test(port) && Number(port) >= 1 && Number(port) <= 65535;
		}
		const pair = authority.split(':');
		if (!validHost(pair[0]) || pair.length > 2)
			return false;
		if (pair.length === 1)
			return true;
		return /^[0-9]{1,5}$/.test(pair[1]) && Number(pair[1]) >= 1 && Number(pair[1]) <= 65535;
	} catch (err) {
		return false;
	}
}

function validStateFile(path) {
	if (!path || path.length > 255 || !path.startsWith('/etc/tailscale/'))
		return false;
	const parts = path.slice('/etc/tailscale/'.length).split('/');
	if (!parts.length)
		return false;
	return parts.every(name => /^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(name));
}

// ---------- 状态与表单数据双向转换 ----------

function statusToFormData(s) {
	const prefs = (s && s.prefs) || {};
	const ac = (s && s.access_control) || {};
	const netfilter = [ 'on', 'nodivert', 'off' ].includes(prefs.netfilter_mode)
		? prefs.netfilter_mode : 'off';
	const fwMode = [ 'nftables', 'iptables' ].includes(prefs.fw_mode)
		? prefs.fw_mode : 'nftables';

	return {
		settings: {
			// 子网与访问控制
			advertise_routes: String(prefs.advertise_routes || ''),
			accept_routes: toFlag(prefs.accept_routes, false),
			snat_subnet_routes: toFlag(prefs.snat_subnet_routes, true),
			ac_ts_to_lan: toFlag(ac.ts_to_lan, false),
			ac_lan_to_ts: toFlag(ac.lan_to_ts, false),
			ac_ts_to_wan: toFlag(ac.ts_to_wan, false),
			ac_masq: toFlag(ac.masq, false),

			// 组网与出口节点
			advertise_exit_node: toFlag(prefs.advertise_exit_node, false),
			exit_node: String(prefs.exit_node || ''),
			exit_node_allow_lan_access: toFlag(prefs.exit_node_allow_lan_access, false),
			accept_dns: toFlag(prefs.accept_dns, true),
			shields_up: toFlag(prefs.shields_up, false),
			ssh: toFlag(prefs.ssh, false),
			auth_key: '',
			hostname: String(prefs.hostname || ''),
			login_server: String(prefs.login_server || ''),
			advertise_tags: String(prefs.advertise_tags || ''),
			netfilter_mode: netfilter,
			reset: '0',

			// 守护进程
			port: String(prefs.port != null ? prefs.port : 41641),
			fw_mode: fwMode,
			state_file: String(prefs.state_file || '/etc/tailscale/tailscaled.state'),
			autostart: toFlag(s && s.enabled, false),
			log_stdout: toFlag(prefs.log_stdout, true),
			log_stderr: toFlag(prefs.log_stderr, true)
		}
	};
}

function extractDaemon(d) {
	return {
		port: parseInt(String(d.port ?? '41641').trim(), 10),
		fw_mode: String(d.fw_mode || 'nftables'),
		state_file: String(d.state_file ?? '').trim(),
		log_stdout: fromFlag(d.log_stdout),
		log_stderr: fromFlag(d.log_stderr),
		autostart: fromFlag(d.autostart)
	};
}

function extractAccess(d) {
	return {
		ac_ts_to_lan: fromFlag(d.ac_ts_to_lan),
		ac_lan_to_ts: fromFlag(d.ac_lan_to_ts),
		ac_ts_to_wan: fromFlag(d.ac_ts_to_wan),
		ac_masq: fromFlag(d.ac_masq)
	};
}

function extractNetwork(d) {
	const advertiseExit = fromFlag(d.advertise_exit_node);
	const exitNode = advertiseExit ? '' : String(d.exit_node ?? '').trim();
	const allowLan = exitNode ? fromFlag(d.exit_node_allow_lan_access) : false;
	return {
		accept_routes: fromFlag(d.accept_routes),
		accept_dns: fromFlag(d.accept_dns),
		advertise_routes: String(d.advertise_routes ?? '').trim(),
		advertise_exit_node: advertiseExit,
		hostname: String(d.hostname ?? '').trim(),
		login_server: String(d.login_server ?? '').trim(),
		exit_node: exitNode,
		exit_node_allow_lan_access: allowLan,
		snat_subnet_routes: fromFlag(d.snat_subnet_routes),
		advertise_tags: String(d.advertise_tags ?? '').trim(),
		shields_up: fromFlag(d.shields_up),
		ssh: fromFlag(d.ssh),
		netfilter_mode: String(d.netfilter_mode || 'off')
	};
}

function extractEphemeral(d) {
	return {
		auth_key: String(d.auth_key ?? '').trim(),
		reset: fromFlag(d.reset)
	};
}

function shallowEqual(a, b) {
	if (!a || !b) return false;
	const keys = Object.keys(a);
	if (keys.length !== Object.keys(b).length) return false;
	return keys.every(k => a[k] === b[k]);
}

function buildBaseline(s) {
	const data = statusToFormData(s).settings;
	const zones = (s && s.wan_zones) || [];
	const allowed = (s && s.allowed_wan_zones) || [];
	return {
		daemon: extractDaemon(data),
		access: extractAccess(data),
		network: extractNetwork(data),
		accessPartial: allowed.length > 0 && allowed.length < zones.length
	};
}

// ---------- 构建标准 LuCI form.JSONMap（5 个原生 s.tab 标签页） ----------

function create(initialStatus, peersView, diagView, readonly) {
	const formData = statusToFormData(initialStatus);
	let latestSubnets = Array.isArray(initialStatus && initialStatus.local_subnets)
		? initialStatus.local_subnets.slice() : [];
	let zoneActive = !!(initialStatus && initialStatus.access_control && initialStatus.access_control.zone_active);
	let manualMasq = false;

	const m = new form.JSONMap(
		formData,
		'Tailscale',
		'基于 WireGuard 的点对点加密组网服务。支持子网路由、出口节点与独立防火墙访问控制；修改配置后请使用页面底部的「保存并应用」或「保存」。'
	);
	m.readonly = !!readonly;

	const s = m.section(form.NamedSection, 'settings', 'settings');
	s.anonymous = true;
	s.addremove = false;

	s.tab('subnet', '子网与访问控制');
	s.tab('network', '组网与出口节点');
	s.tab('daemon', '守护进程');
	s.tab('peers', '节点列表');
	s.tab('diagnostics', '接口与日志');

	let o;

	// ==================== 标签页 1：子网与访问控制 ====================

	const routesOpt = s.taboption('subnet', form.Value, 'advertise_routes',
		'通告子网路由',
		'多个网段用英文逗号分隔，例如 192.168.1.0/24。应用后请在 Tailscale 管理控制台批准路由，并在下方放行局域网访问。');
	routesOpt.placeholder = '192.168.1.0/24';
	routesOpt.rmempty = true;
	routesOpt.validate = function(section_id, value) {
		const v = String(value || '').trim();
		if (!v) return true;
		if (v.length > 4096)
			return '通告子网路由内容过长。';
		for (const item of v.split(',')) {
			if (!validCIDR(item.trim()))
				return '请使用网络地址和前缀长度，例如 192.168.1.0/24。多个网段用英文逗号分隔。';
		}
		return true;
	};

	let fillButtonEl = null;
	const fillSubnetsOpt = s.taboption('subnet', form.Button, '_fill_subnets',
		'本机局域网网段',
		'自动识别路由器当前局域网网段，点击一键追加到上方「通告子网路由」。');
	fillSubnetsOpt.inputstyle = 'action';
	fillSubnetsOpt.inputtitle = latestSubnets.length
		? ('一键填入 ' + latestSubnets.join(', '))
		: '未检测到本地网段';
	fillSubnetsOpt.renderWidget = function() {
		const node = form.Button.prototype.renderWidget.apply(this, arguments);
		fillButtonEl = node.tagName === 'BUTTON' ? node : node.querySelector('button');
		if (fillButtonEl && !latestSubnets.length)
			fillButtonEl.disabled = true;
		return node;
	};
	fillSubnetsOpt.onclick = function(ev, section_id) {
		if (!latestSubnets.length) {
			ui.addNotification(null, E('p', '未检测到本机局域网网段，请手动填写。'), 'warning');
			return;
		}
		const uiEl = routesOpt.getUIElement(section_id);
		if (!uiEl) return;
		const current = String(uiEl.getValue() || '')
			.split(/[,，]/)
			.map(r => r.trim())
			.filter(Boolean);
		const merged = Array.from(new Set(current.concat(latestSubnets)));
		uiEl.setValue(merged.join(','));
		const input = uiEl.node ? (uiEl.node.querySelector('input') || uiEl.node) : null;
		if (input) {
			input.dispatchEvent(new Event('input', { bubbles: true }));
			input.dispatchEvent(new Event('change', { bubbles: true }));
		}
	};

	o = s.taboption('subnet', form.Flag, 'accept_routes',
		'接收其他节点的路由',
		'允许本路由器学习并使用其他 Tailscale 节点通告的子网路由。');
	o.default = '0';
	o.rmempty = false;

	o = s.taboption('subnet', form.Flag, 'snat_subnet_routes',
		'转发子网流量时转换源地址（SNAT）',
		'对发往本地子网的组网流量做源地址转换，局域网设备无需额外配置回程静态路由。');
	o.default = '1';
	o.rmempty = false;

	// 防火墙冲突与外网区域实时状态说明（仅只读展示，轮询时就地刷新文本）。
	const fwStatusBox = E('div', { 'class': 'ts-fw-status' }, '正在检查防火墙区域…');
	const fwStatusOpt = s.taboption('subnet', form.DummyValue, '_firewall_status',
		'防火墙访问控制状态',
		'独立维护 tailscale_ui 区域，不干扰校园网多拨与硬件流控。启用任一项将允许组网设备访问路由器本机，全部关闭并保存即可移除专用区域。');
	fwStatusOpt.renderWidget = function() {
		return fwStatusBox;
	};

	const acLanFromTs = s.taboption('subnet', form.Flag, 'ac_ts_to_lan',
		'允许组网设备访问局域网',
		'远端 Tailscale 设备可访问本机通告的局域网子网（如 NAS、本地服务器）。');
	acLanFromTs.default = '0';
	acLanFromTs.rmempty = false;

	const acTsFromLan = s.taboption('subnet', form.Flag, 'ac_lan_to_ts',
		'允许局域网访问组网设备',
		'本地局域网设备可主动访问其他 Tailscale 节点及本机已接收的远端子网。');
	acTsFromLan.default = '0';
	acTsFromLan.rmempty = false;

	const acWanFromTs = s.taboption('subnet', form.Flag, 'ac_ts_to_wan',
		'允许组网设备通过本机上网',
		'本机作为出口节点时需要开启，自动放行已检测到的普通外网（wan）和校园网（cpwan）出口。');
	acWanFromTs.default = '0';
	acWanFromTs.rmempty = false;

	const acMasq = s.taboption('subnet', form.Flag, 'ac_masq',
		'开启地址伪装与报文长度调整',
		'进入组网的流量使用本机虚拟地址（MASQ），并自动调整 TCP 分段大小（mtu_fix），减少传输中断。');
	acMasq.default = '0';
	acMasq.rmempty = false;

	// 初次放行时默认配合开启地址伪装，用户手动切换后尊重其独立选择。
	acMasq.onchange = function() {
		manualMasq = true;
	};
	function autoToggleMasq(ev, section_id) {
		if (zoneActive || manualMasq) return;
		const anyChecked = [ acLanFromTs, acTsFromLan, acWanFromTs ].some(opt => {
			const el = opt.getUIElement(section_id);
			return el && fromFlag(el.getValue());
		});
		const masqEl = acMasq.getUIElement(section_id);
		if (masqEl)
			masqEl.setValue(anyChecked ? '1' : '0');
	}
	acLanFromTs.onchange = autoToggleMasq;
	acTsFromLan.onchange = autoToggleMasq;
	acWanFromTs.onchange = autoToggleMasq;

	// ==================== 标签页 2：组网与出口节点 ====================

	o = s.taboption('network', form.Flag, 'advertise_exit_node',
		'将本机通告为出口节点',
		'允许其他 Tailscale 设备经由本路由器上网（需同时在「子网与访问控制」中放行外网访问，并在控制台批准）。与使用其他出口节点互斥。');
	o.default = '0';
	o.rmempty = false;

	o = s.taboption('network', form.Value, 'exit_node',
		'使用出口节点',
		'下拉选择在线可用出口节点，或手动输入节点名称 / Tailscale IP；留空表示停用。');
	o.placeholder = '留空停用，或输入节点名称 / Tailscale IP';
	o.optional = true;
	o.rmempty = true;
	o.depends('advertise_exit_node', '0');
	o.value('', '停用（不使用出口节点）');
	const initialPeers = Array.isArray(initialStatus && initialStatus.peers)
		? initialStatus.peers : Object.values((initialStatus && initialStatus.peers) || {});
	for (const peer of initialPeers) {
		if (!peer.online || !peer.exit_node_option) continue;
		const ip = S.addresses(peer)[0];
		if (ip)
			o.value(ip, S.hostname(peer) + ' (' + ip + ')');
	}
	o.validate = function(section_id, value) {
		const v = String(value || '').trim();
		if (!v) return true;
		return validHost(v) ? true : '出口节点须为有效的主机名、域名或 IP 地址。';
	};

	o = s.taboption('network', form.Flag, 'exit_node_allow_lan_access',
		'使用出口时仍可访问本地局域网',
		'启用远端出口节点转发流量时，保持本机与局域网设备之间的直接连通。');
	o.default = '0';
	o.rmempty = false;
	o.depends({ advertise_exit_node: '0', exit_node: /\S/ });

	o = s.taboption('network', form.Flag, 'accept_dns',
		'使用 MagicDNS',
		'接收控制面下发的 DNS 配置与 Tailscale 节点域名解析。');
	o.default = '1';
	o.rmempty = false;

	o = s.taboption('network', form.Flag, 'shields_up',
		'拒绝其他节点主动连接本机（Shields Up）',
		'开启后屏蔽所有入站组网连接，仅允许本机主动访问其他节点。');
	o.default = '0';
	o.rmempty = false;

	o = s.taboption('network', form.Flag, 'ssh',
		'启用 Tailscale SSH',
		'允许通过 Tailscale 身份认证直接 SSH 登录本机。');
	o.default = '0';
	o.rmempty = false;

	const authKeyOpt = s.taboption('network', form.Value, 'auth_key',
		'一次性预认证密钥',
		'留空使用浏览器登录。仅用于本次「保存并应用」连接，提交后立即清空且绝不写入配置文件。');
	authKeyOpt.password = true;
	authKeyOpt.placeholder = '留空使用浏览器登录';
	authKeyOpt.rmempty = true;
	authKeyOpt.validate = function(section_id, value) {
		const v = String(value || '').trim();
		if (!v) return true;
		return (v.length <= 2048 && /^[A-Za-z0-9][A-Za-z0-9._=-]*$/.test(v))
			? true : '预认证密钥格式无效。';
	};

	o = s.taboption('network', form.Value, 'hostname',
		'节点主机名',
		'在 Tailscale 控制台中显示的设备名，留空则默认使用系统主机名。限 63 位字母、数字和连字符。');
	o.placeholder = '默认使用系统主机名';
	o.rmempty = true;
	o.validate = function(section_id, value) {
		const v = String(value || '').trim();
		if (!v) return true;
		return validLabel(v) ? true : '主机名限 63 位字母、数字和连字符，首尾不能是连字符。';
	};

	o = s.taboption('network', form.Value, 'login_server',
		'Headscale 控制服务器地址',
		'留空使用 Tailscale 官方控制面。填写自建 Headscale 地址时须为 HTTP 或 HTTPS，且不能包含凭据、查询参数或片段。');
	o.placeholder = '留空使用 Tailscale 官方服务';
	o.rmempty = true;
	o.validate = function(section_id, value) {
		const v = String(value || '').trim();
		if (!v) return true;
		return validServer(v) ? true : '控制服务器须为 HTTP 或 HTTPS 地址，不能包含凭据、查询参数或片段。';
	};

	o = s.taboption('network', form.Value, 'advertise_tags',
		'访问控制标签',
		'多个标签用英文逗号分隔，自动补全 tag: 前缀，例如 tag:router,tag:home。');
	o.placeholder = '例如 tag:router,tag:home';
	o.rmempty = true;
	o.validate = function(section_id, value) {
		const v = String(value || '').trim();
		if (!v) return true;
		if (v.length > 4096)
			return '标签内容过长。';
		for (const item of v.split(',')) {
			const tag = item.trim().replace(/^tag:/i, '');
			if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(tag))
				return '标签用英文逗号分隔，以字母或数字开头，可包含点、下划线和连字符，例如 tag:router。';
		}
		return true;
	};

	o = s.taboption('network', form.ListValue, 'netfilter_mode',
		'系统防火墙规则（Netfilter）',
		'警告：本固件请保持「不创建规则（off）」并使用「子网与访问控制」中的独立防火墙规则；Tailscale 自动规则会创建清零高 8 位 fwmark 的 ip mangle 表，触发校园网多拨冲突保护导致断网！');
	o.value('off', '不创建规则（推荐，由本页防火墙控制）');
	o.value('nodivert', '仅创建规则，手动挂接（nodivert）');
	o.value('on', '自动创建并启用（与校园网多拨冲突）');
	o.default = 'off';
	o.rmempty = false;

	const resetOpt = s.taboption('network', form.Flag, 'reset',
		'连接时重置未指定的组网参数',
		'仅在本次「保存并应用」时传入 --reset，用于恢复命令行遗留的非默认参数，提交后自动取消勾选。');
	resetOpt.default = '0';
	resetOpt.rmempty = false;

	// ==================== 标签页 3：守护进程 ====================

	o = s.taboption('daemon', form.Value, 'port',
		'监听端口',
		'Tailscale WireGuard UDP 监听端口（1–65535），默认 41641。若使用校园网多拨，请与多拨入站端口保持一致。');
	o.datatype = 'range(1,65535)';
	o.default = '41641';
	o.placeholder = '41641';
	o.rmempty = false;
	o.validate = function(section_id, value) {
		const v = String(value || '').trim();
		if (!/^[0-9]{1,5}$/.test(v))
			return '端口必须为 1 至 65535 的整数。';
		const n = parseInt(v, 10);
		return (n >= 1 && n <= 65535) ? true : '端口必须为 1 至 65535 的整数。';
	};

	o = s.taboption('daemon', form.ListValue, 'fw_mode',
		'防火墙后端',
		'守护进程防火墙模式，OpenWrt / ImmortalWrt 25.12 推荐使用 nftables。');
	o.value('nftables', '新版框架（nftables）');
	o.value('iptables', '传统框架（iptables）');
	o.default = 'nftables';
	o.rmempty = false;

	o = s.taboption('daemon', form.Value, 'state_file',
		'状态文件路径',
		'必须位于 /etc/tailscale/ 下的已有目录中，不能使用符号链接。');
	o.default = '/etc/tailscale/tailscaled.state';
	o.placeholder = '/etc/tailscale/tailscaled.state';
	o.rmempty = false;
	o.validate = function(section_id, value) {
		const v = String(value || '').trim();
		return validStateFile(v) ? true : '状态文件必须位于 /etc/tailscale/ 下的已有目录中，不能使用符号链接。';
	};

	o = s.taboption('daemon', form.Flag, 'autostart',
		'开机自启',
		'系统启动时自动拉起 Tailscale 守护进程。');
	o.default = '0';
	o.rmempty = false;

	o = s.taboption('daemon', form.Flag, 'log_stdout',
		'记录标准输出',
		'将守护进程标准输出写入系统日志。');
	o.default = '1';
	o.rmempty = false;

	o = s.taboption('daemon', form.Flag, 'log_stderr',
		'记录错误输出',
		'将守护进程错误输出写入系统日志。');
	o.default = '1';
	o.rmempty = false;

	// ==================== 标签页 4：节点列表 ====================

	const peersOpt = s.taboption('peers', form.DummyValue, '_peers_panel');
	peersOpt.render = function(option_index, section_id) {
		return E('div', { id: this.cbid(section_id), 'class': 'ts-fullwidth' }, [
			peersView.element
		]);
	};

	// ==================== 标签页 5：接口与日志 ====================

	const diagOpt = s.taboption('diagnostics', form.DummyValue, '_diagnostics_panel');
	diagOpt.render = function(option_index, section_id) {
		return E('div', { id: this.cbid(section_id), 'class': 'ts-fullwidth' }, [
			diagView.element
		]);
	};

	// 仅刷新只读提示文本与本地网段快捷按钮，绝不覆写任何用户正在编辑的表单字段。
	function updateLiveInfo(st) {
		zoneActive = !!(st && st.access_control && st.access_control.zone_active);
		latestSubnets = Array.isArray(st && st.local_subnets) ? st.local_subnets.slice() : [];

		if (fillButtonEl) {
			const nextTitle = latestSubnets.length
				? ('一键填入 ' + latestSubnets.join(', '))
				: '未检测到本地网段';
			if (fillButtonEl.textContent !== nextTitle)
				fillButtonEl.textContent = nextTitle;
			fillButtonEl.disabled = !!readonly || !latestSubnets.length;
		}

		const zones = (st && st.wan_zones) || [];
		const allowed = (st && st.allowed_wan_zones) || [];
		const partial = allowed.length > 0 && allowed.length < zones.length;
		const conflict = !!(st && st.firewall_conflict);
		fwStatusBox.className = 'ts-fw-status' + (conflict || partial ? ' ts-warn-text' : '');
		fwStatusBox.textContent = conflict
			? '警告：防火墙已有同名配置或其他区域已绑定 tailscale0，无法直接接管，请先排查冲突。'
			: '外网区域：' + (zones.join('、') || '未检测到') + '。' + S.campusStatus(st) + '。' +
			  (partial ? '当前仅放行了 ' + allowed.join('、') + '，请勾选「允许组网设备通过本机上网」并保存以放行全部出口。' : '');
	}

	// 提交后立即清空一次性密钥和重置勾选，避免敏感凭据滞留在内存或 DOM 中。
	function clearEphemeral() {
		formData.settings.auth_key = '';
		formData.settings.reset = '0';
		const keyEl = authKeyOpt.getUIElement('settings');
		if (keyEl) keyEl.setValue('');
		const resetEl = resetOpt.getUIElement('settings');
		if (resetEl) resetEl.setValue('0');
	}

	updateLiveInfo(initialStatus);

	return {
		map: m,
		data: formData,
		updateLiveInfo,
		clearEphemeral
	};
}

return baseclass.extend({
	create,
	statusToFormData,
	buildBaseline,
	extractDaemon,
	extractAccess,
	extractNetwork,
	extractEphemeral,
	shallowEqual
});
