'use strict';
'require baseclass';
'require tailscale.components as UI';

/* 子网与组网设置标签页：负责全部配置表单渲染、前端校验、互斥联动与脏状态追踪。 */

// ---------- 前端校验函数（与后端 rpcd ucode 规则严格对齐） ----------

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
	for (const g of groups)
		bytes.push((g >> 8) & 0xff, g & 0xff);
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

function toBool(value, fallback) {
	if (value === undefined || value === null) return !!fallback;
	return value === true || value === 1 || value === '1';
}

function shallowEqual(a, b) {
	if (!a || !b) return false;
	const keys = Object.keys(a);
	if (keys.length !== Object.keys(b).length) return false;
	return keys.every(k => a[k] === b[k]);
}

// 从后端 status 快照构建三组基准配置，用于精确判断脏状态。
function buildBaseline(s) {
	const prefs = (s && s.prefs) || {};
	const ac = (s && s.access_control) || {};
	const zones = UI.array(s && s.wan_zones);
	const allowed = UI.array(s && s.allowed_wan_zones);
	const advertiseExit = toBool(prefs.advertise_exit_node, false);
	const exitNode = advertiseExit ? '' : String(prefs.exit_node || '').trim();
	const allowLan = exitNode ? toBool(prefs.exit_node_allow_lan_access, false) : false;

	return {
		daemon: {
			port: Number.isInteger(Number(prefs.port)) && Number(prefs.port) >= 1 && Number(prefs.port) <= 65535
				? Number(prefs.port) : 41641,
			fw_mode: [ 'nftables', 'iptables' ].includes(prefs.fw_mode) ? prefs.fw_mode : 'nftables',
			state_file: String(prefs.state_file || '/etc/tailscale/tailscaled.state'),
			log_stdout: toBool(prefs.log_stdout, true),
			log_stderr: toBool(prefs.log_stderr, true),
			autostart: toBool(s && s.enabled, false)
		},
		access: {
			ac_ts_to_lan: toBool(ac.ts_to_lan, false),
			ac_lan_to_ts: toBool(ac.lan_to_ts, false),
			ac_ts_to_wan: toBool(ac.ts_to_wan, false),
			ac_masq: toBool(ac.masq, false)
		},
		network: {
			accept_routes: toBool(prefs.accept_routes, false),
			accept_dns: toBool(prefs.accept_dns, true),
			advertise_routes: String(prefs.advertise_routes || '').trim(),
			advertise_exit_node: advertiseExit,
			hostname: String(prefs.hostname || '').trim(),
			login_server: String(prefs.login_server || '').trim(),
			exit_node: exitNode,
			exit_node_allow_lan_access: allowLan,
			snat_subnet_routes: toBool(prefs.snat_subnet_routes, true),
			advertise_tags: String(prefs.advertise_tags || '').trim(),
			shields_up: toBool(prefs.shields_up, false),
			ssh: toBool(prefs.ssh, false),
			netfilter_mode: [ 'on', 'nodivert', 'off' ].includes(prefs.netfilter_mode) ? prefs.netfilter_mode : 'off'
		},
		accessPartial: allowed.length > 0 && allowed.length < zones.length
	};
}

function create(initialStatus, options) {
	const opts = options || {};
	let readonly = !!opts.readonly;
	let baseline = buildBaseline(initialStatus);
	let latestSubnets = UI.array(initialStatus && initialStatus.local_subnets).filter(Boolean);
	let zoneActive = !!(initialStatus && initialStatus.access_control && initialStatus.access_control.zone_active);
	let manualMasq = false;
	let lastExitsSnapshot = '';

	// ---------- 表单控件实例 ----------

	// 1. 子网与防火墙访问控制
	const cAdvertiseRoutes = UI.textInput(baseline.network.advertise_routes, {
		placeholder: '例如 192.168.1.0/24',
		'class': 'ts-mono'
	});
	const fillSubnetsBtn = UI.btn('填入本机局域网网段', () => {
		if (!latestSubnets.length || readonly) return;
		const current = cAdvertiseRoutes.value
			.split(/[,，]/)
			.map(r => r.trim())
			.filter(Boolean);
		const merged = Array.from(new Set(current.concat(latestSubnets)));
		cAdvertiseRoutes.value = merged.join(',');
		clearError('advertise_routes');
		notifyDirty();
	}, 'is-sm');
	const subnetChips = E('div', { 'class': 'ts-chips' });

	const cAcceptRoutes = UI.toggle(baseline.network.accept_routes, () => notifyDirty(), '允许学习其他节点通告的子网路由', readonly);
	const cSnatRoutes = UI.toggle(baseline.network.snat_subnet_routes, () => notifyDirty(), '对发往本地子网的组网流量做源地址转换', readonly);

	const fwStatusBanner = E('div', { 'class': 'ts-banner', role: 'status' });

	const cAcTsToLan = UI.toggle(baseline.access.ac_ts_to_lan, () => { autoToggleMasq(); notifyDirty(); }, '远端组网设备可访问本机通告的局域网子网', readonly);
	const cAcLanToTs = UI.toggle(baseline.access.ac_lan_to_ts, () => { autoToggleMasq(); notifyDirty(); }, '局域网设备可主动访问其他组网节点及远端子网', readonly);
	const cAcTsToWan = UI.toggle(baseline.access.ac_ts_to_wan, () => { autoToggleMasq(); notifyDirty(); }, '本机作出口节点时放行普通外网与校园网出口', readonly);
	const cAcMasq = UI.toggle(baseline.access.ac_masq, () => { manualMasq = true; notifyDirty(); }, '进入组网的流量使用虚拟地址并自动调整 TCP 分段（mtu_fix）', readonly);

	// 2. 组网与出口节点
	const cAdvertiseExit = UI.toggle(baseline.network.advertise_exit_node, () => {
		syncExitLinkage('advertise');
		notifyDirty();
	}, '允许其他组网设备经由本路由器上网', readonly);

	const cExitNode = UI.textInput(baseline.network.exit_node, {
		placeholder: '留空停用，或输入节点名称 / Tailscale IP',
		'class': 'ts-mono'
	});
	const exitChips = E('div', { 'class': 'ts-chips' });
	const cExitAllowLan = UI.toggle(baseline.network.exit_node_allow_lan_access, () => notifyDirty(), '使用远端出口时保持本机与局域网直连', readonly);

	const cAcceptDns = UI.toggle(baseline.network.accept_dns, () => notifyDirty(), '接收控制面下发的 MagicDNS 解析配置', readonly);
	const cShieldsUp = UI.toggle(baseline.network.shields_up, () => notifyDirty(), '屏蔽所有入站组网连接，仅允许本机主动出站', readonly);
	const cSsh = UI.toggle(baseline.network.ssh, () => notifyDirty(), '允许通过 Tailscale 身份认证直接 SSH 登录本机', readonly);

	const cAuthKey = UI.textInput('', {
		type: 'password',
		autocomplete: 'new-password',
		placeholder: '留空使用浏览器登录（一次性，绝不落盘）',
		'class': 'ts-mono'
	});

	const cHostname = UI.textInput(baseline.network.hostname, { placeholder: '留空默认使用系统主机名' });
	const cLoginServer = UI.textInput(baseline.network.login_server, {
		type: 'url',
		placeholder: '留空使用 Tailscale 官方服务'
	});
	const cAdvertiseTags = UI.textInput(baseline.network.advertise_tags, {
		placeholder: '例如 tag:router,tag:home',
		'class': 'ts-mono'
	});
	const cNetfilterMode = UI.select(baseline.network.netfilter_mode, [
		[ 'off', '不创建规则（off，推荐，由本页防火墙控制）' ],
		[ 'nodivert', '仅创建规则，手动挂接（nodivert）' ],
		[ 'on', '自动创建并启用（on，与校园网多拨冲突）' ]
	]);
	const netfilterWarnBanner = E('div', { 'class': 'ts-banner is-err ts-hidden', role: 'alert' }, [
		UI.label('span', '警告：非 off 模式会导致 Tailscale 自动创建清零高 8 位 fwmark 的 ip mangle 表，破坏校园网多拨分流并触发冲突保护断网！建议保持「不创建规则（off）」。')
	]);
	const cReset = UI.toggle(false, () => notifyDirty(), '本次「保存并应用」时传入 --reset 恢复未指定参数（提交后自动取消）', readonly);

	// 3. 守护进程设置
	const cPort = UI.textInput(String(baseline.daemon.port), {
		type: 'number',
		min: 1,
		max: 65535,
		placeholder: '41641',
		'class': 'ts-mono'
	});
	const cFwMode = UI.select(baseline.daemon.fw_mode, [
		[ 'nftables', '新版框架（nftables，推荐）' ],
		[ 'iptables', '传统框架（iptables）' ]
	]);
	const cStateFile = UI.textInput(baseline.daemon.state_file, {
		placeholder: '/etc/tailscale/tailscaled.state',
		'class': 'ts-mono'
	});
	const cAutostart = UI.toggle(baseline.daemon.autostart, () => notifyDirty(), '系统启动时自动拉起 Tailscale 守护进程', readonly);
	const cLogStdout = UI.toggle(baseline.daemon.log_stdout, () => notifyDirty(), '将守护进程标准输出写入系统日志', readonly);
	const cLogStderr = UI.toggle(baseline.daemon.log_stderr, () => notifyDirty(), '将守护进程错误输出写入系统日志', readonly);

	// ---------- 组装表单行并登记错误槽 ----------
	const fields = {
		advertise_routes: UI.field('通告子网路由', [
			E('div', { 'class': 'ts-field-inline' }, [ cAdvertiseRoutes, fillSubnetsBtn ]),
			subnetChips
		], '多个网段用英文逗号分隔，应用后请在 Tailscale 控制台批准路由并在下方放行局域网访问。'),
		accept_routes: UI.field('接收其他节点路由', cAcceptRoutes),
		snat_subnet_routes: UI.field('子网流量源地址转换', cSnatRoutes, '开启后局域网设备无需配置额外静态回程路由。'),

		ac_ts_to_lan: UI.field('组网访问局域网', cAcTsToLan),
		ac_lan_to_ts: UI.field('局域网访问组网', cAcLanToTs),
		ac_ts_to_wan: UI.field('组网经本机上网', cAcTsToWan),
		ac_masq: UI.field('地址伪装与 MTU 调整', cAcMasq),

		advertise_exit_node: UI.field('通告本机为出口节点', cAdvertiseExit, '与下方「使用出口节点」互斥；开启后需在上方放行外网访问并在控制台批准。'),
		exit_node: UI.field('使用出口节点', [ cExitNode, exitChips ], '点击下方在线出口快捷填入，或手动填写节点名 / Tailscale IP；留空停用。'),
		exit_node_allow_lan_access: UI.field('使用出口时访问局域网', cExitAllowLan),
		accept_dns: UI.field('使用 MagicDNS', cAcceptDns),
		shields_up: UI.field('屏蔽入站（Shields Up）', cShieldsUp),
		ssh: UI.field('启用 Tailscale SSH', cSsh),
		auth_key: UI.field('一次性预认证密钥', cAuthKey, '仅用于本次「保存并应用」连接，提交后立即清空且绝不写入配置文件；点击「保存」时不会发送。'),

		hostname: UI.field('节点主机名', cHostname, '限 63 位字母、数字和连字符，首尾不能是连字符。'),
		login_server: UI.field('Headscale 控制服务器', cLoginServer, '须为 HTTP 或 HTTPS 地址，不能包含凭据、查询参数或片段。'),
		advertise_tags: UI.field('访问控制标签', cAdvertiseTags, '英文逗号分隔，自动补全 tag: 前缀。'),
		netfilter_mode: UI.field('系统防火墙规则（Netfilter）', [ cNetfilterMode, netfilterWarnBanner ], '本固件由上方独立防火墙区域接管转发，默认请保持「off」。'),
		reset: UI.field('重置未指定组网参数', cReset),

		port: UI.field('监听端口（UDP）', cPort, '1–65535 整数，默认 41641。若使用校园网多拨，请与多拨入站端口保持一致。'),
		fw_mode: UI.field('防火墙后端', cFwMode, 'OpenWrt / ImmortalWrt 25.12 推荐使用 nftables。'),
		state_file: UI.field('状态文件路径', cStateFile, '必须位于 /etc/tailscale/ 下的已有目录中，不能使用符号链接。'),
		autostart: UI.field('开机自启', cAutostart),
		log_stdout: UI.field('记录标准输出', cLogStdout),
		log_stderr: UI.field('记录错误输出', cLogStderr)
	};

	const inputMap = {
		advertise_routes: cAdvertiseRoutes,
		exit_node: cExitNode,
		auth_key: cAuthKey,
		hostname: cHostname,
		login_server: cLoginServer,
		advertise_tags: cAdvertiseTags,
		netfilter_mode: cNetfilterMode,
		port: cPort,
		fw_mode: cFwMode,
		state_file: cStateFile
	};

	const advancedKeys = [ 'hostname', 'login_server', 'advertise_tags', 'netfilter_mode', 'reset' ];
	const advancedFold = UI.fold('高级组网与防火墙规则（主机名 / Headscale / 标签 / Netfilter）', [
		E('div', { 'class': 'ts-form' }, [
			fields.hostname,
			fields.login_server,
			fields.advertise_tags,
			fields.netfilter_mode,
			fields.reset
		])
	], baseline.network.netfilter_mode !== 'off' || !!baseline.network.login_server);

	// 卡片 1：子网路由与防火墙访问控制
	const subnetCard = UI.card('子网路由与防火墙访问控制', [
		E('div', { 'class': 'ts-form' }, [
			fields.advertise_routes,
			fields.accept_routes,
			fields.snat_subnet_routes,
			UI.label('div', '独立防火墙访问控制（tailscale_ui）', 'ts-subhead'),
			UI.label('div', '独立维护 tailscale_ui 区域，不干扰校园网多拨与硬件流控。启用任一项将允许组网设备访问路由器本机，全部关闭并保存即可移除专用区域。', 'ts-muted'),
			fwStatusBanner,
			fields.ac_ts_to_lan,
			fields.ac_lan_to_ts,
			fields.ac_ts_to_wan,
			fields.ac_masq
		])
	]);

	// 卡片 2：组网与出口节点
	const networkCard = UI.card('组网与出口节点', [
		E('div', { 'class': 'ts-form' }, [
			fields.advertise_exit_node,
			fields.exit_node,
			fields.exit_node_allow_lan_access,
			fields.accept_dns,
			fields.shields_up,
			fields.ssh,
			fields.auth_key
		]),
		advancedFold
	]);

	// 卡片 3：守护进程设置
	const daemonCard = UI.card('守护进程设置', [
		E('div', { 'class': 'ts-form' }, [
			fields.port,
			fields.fw_mode,
			fields.state_file,
			fields.autostart,
			fields.log_stdout,
			fields.log_stderr
		])
	]);

	const element = E('div', { 'class': 'ts-pane' }, [
		subnetCard,
		networkCard,
		daemonCard
	]);

	// ---------- 联动、校验与状态同步逻辑 ----------

	function setError(key, msg) {
		const f = fields[key];
		if (f && f._error) f._error.textContent = msg || '';
		const inp = inputMap[key];
		if (inp) inp.classList.toggle('is-invalid', !!msg);
	}

	function clearError(key) {
		setError(key, '');
	}

	function clearAllErrors() {
		Object.keys(fields).forEach(clearError);
	}

	// 初次开启转发项时默认联动开启地址伪装，用户手动切换后尊重其独立选择。
	function autoToggleMasq() {
		if (zoneActive || manualMasq) return;
		const anyOn = cAcTsToLan._input.checked || cAcLanToTs._input.checked || cAcTsToWan._input.checked;
		cAcMasq._setChecked(anyOn);
	}

	// 「通告本机为出口节点」与「使用出口节点」互斥联动；「允许访问局域网」依赖使用出口节点。
	function syncExitLinkage(source) {
		if (source === 'advertise' && cAdvertiseExit._input.checked) {
			cExitNode.value = '';
			clearError('exit_node');
		}
		if (source === 'exit' && cExitNode.value.trim()) {
			cAdvertiseExit._setChecked(false);
		}
		const advOn = cAdvertiseExit._input.checked;
		const hasExit = !advOn && !!cExitNode.value.trim();

		cExitNode.disabled = readonly || advOn;
		cAdvertiseExit._setDisabled(readonly || (!advOn && !!cExitNode.value.trim()));
		if (!hasExit) cExitAllowLan._setChecked(false);
		cExitAllowLan._setDisabled(readonly || !hasExit);

		exitChips.querySelectorAll('button').forEach(b => {
			b.disabled = readonly || advOn;
		});
	}

	function syncNetfilterWarning() {
		const risky = cNetfilterMode.value !== 'off';
		netfilterWarnBanner.classList.toggle('ts-hidden', !risky);
		if (risky) advancedFold.open = true;
	}

	function readState() {
		const advertiseExit = cAdvertiseExit._input.checked;
		const exitNode = advertiseExit ? '' : cExitNode.value.trim();
		const allowLan = exitNode ? cExitAllowLan._input.checked : false;

		return {
			daemon: {
				port: parseInt(cPort.value.trim(), 10),
				fw_mode: cFwMode.value,
				state_file: cStateFile.value.trim(),
				log_stdout: cLogStdout._input.checked,
				log_stderr: cLogStderr._input.checked,
				autostart: cAutostart._input.checked
			},
			access: {
				ac_ts_to_lan: cAcTsToLan._input.checked,
				ac_lan_to_ts: cAcLanToTs._input.checked,
				ac_ts_to_wan: cAcTsToWan._input.checked,
				ac_masq: cAcMasq._input.checked
			},
			network: {
				accept_routes: cAcceptRoutes._input.checked,
				accept_dns: cAcceptDns._input.checked,
				advertise_routes: cAdvertiseRoutes.value.trim(),
				advertise_exit_node: advertiseExit,
				hostname: cHostname.value.trim(),
				login_server: cLoginServer.value.trim(),
				exit_node: exitNode,
				exit_node_allow_lan_access: allowLan,
				snat_subnet_routes: cSnatRoutes._input.checked,
				advertise_tags: cAdvertiseTags.value.trim(),
				shields_up: cShieldsUp._input.checked,
				ssh: cSsh._input.checked,
				netfilter_mode: cNetfilterMode.value
			},
			ephemeral: {
				auth_key: cAuthKey.value.trim(),
				reset: cReset._input.checked
			}
		};
	}

	function getPayload() {
		const cur = readState();
		const daemonChanged = !shallowEqual(cur.daemon, baseline.daemon);
		const accessChanged = !shallowEqual(cur.access, baseline.access) ||
			(baseline.accessPartial && cur.access.ac_ts_to_wan);
		const networkChanged = !shallowEqual(cur.network, baseline.network);
		const ephemeralDirty = !!(cur.ephemeral.auth_key || cur.ephemeral.reset);
		return {
			...cur,
			daemonChanged,
			accessChanged,
			networkChanged,
			ephemeralDirty,
			isDirty: daemonChanged || accessChanged || networkChanged || ephemeralDirty
		};
	}

	function isDirty() {
		return getPayload().isDirty;
	}

	function notifyDirty() {
		if (typeof opts.onDirtyChange === 'function')
			opts.onDirtyChange(isDirty());
	}

	// 绑定输入事件
	[ cAdvertiseRoutes, cAuthKey, cHostname, cLoginServer, cAdvertiseTags, cPort, cStateFile ].forEach(inp => {
		inp.addEventListener('input', () => {
			for (const k of Object.keys(inputMap)) {
				if (inputMap[k] === inp) clearError(k);
			}
			notifyDirty();
		});
	});
	cExitNode.addEventListener('input', () => {
		clearError('exit_node');
		syncExitLinkage('exit');
		notifyDirty();
	});
	cNetfilterMode.addEventListener('change', () => {
		clearError('netfilter_mode');
		syncNetfilterWarning();
		notifyDirty();
	});
	cFwMode.addEventListener('change', () => {
		clearError('fw_mode');
		notifyDirty();
	});

	// 校验全部字段，失败时高亮所有错误并自动展开高级折叠面板。
	function validate() {
		clearAllErrors();
		let firstErrKey = null;
		const fail = (key, msg) => {
			setError(key, msg);
			if (!firstErrKey) firstErrKey = key;
		};

		const routes = cAdvertiseRoutes.value.trim();
		if (routes) {
			if (routes.length > 4096) {
				fail('advertise_routes', '通告子网路由内容过长。');
			} else {
				for (const item of routes.split(',')) {
					if (!validCIDR(item.trim())) {
						fail('advertise_routes', '请使用网络地址和前缀长度，例如 192.168.1.0/24。多个网段用英文逗号分隔。');
						break;
					}
				}
			}
		}

		const advExit = cAdvertiseExit._input.checked;
		const exitNode = cExitNode.value.trim();
		if (!advExit && exitNode && !validHost(exitNode))
			fail('exit_node', '出口节点须为有效的主机名、域名或 IP 地址。');

		const key = cAuthKey.value.trim();
		if (key && (key.length > 2048 || !/^[A-Za-z0-9][A-Za-z0-9._=-]*$/.test(key)))
			fail('auth_key', '预认证密钥格式无效。');

		const host = cHostname.value.trim();
		if (host && !validLabel(host))
			fail('hostname', '主机名限 63 位字母、数字和连字符，首尾不能是连字符。');

		const server = cLoginServer.value.trim();
		if (server && !validServer(server))
			fail('login_server', '控制服务器须为 HTTP 或 HTTPS 地址，不能包含凭据、查询参数或片段。');

		const tags = cAdvertiseTags.value.trim();
		if (tags) {
			if (tags.length > 4096) {
				fail('advertise_tags', '标签内容过长。');
			} else {
				for (const item of tags.split(',')) {
					const tag = item.trim().replace(/^tag:/i, '');
					if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(tag)) {
						fail('advertise_tags', '标签用英文逗号分隔，以字母或数字开头，可包含点、下划线和连字符，例如 tag:router。');
						break;
					}
				}
			}
		}

		if (![ 'on', 'nodivert', 'off' ].includes(cNetfilterMode.value))
			fail('netfilter_mode', '请选择系统防火墙规则的处理方式。');

		const portStr = cPort.value.trim();
		const portNum = parseInt(portStr, 10);
		if (!/^[0-9]{1,5}$/.test(portStr) || !Number.isInteger(portNum) || portNum < 1 || portNum > 65535)
			fail('port', '端口必须为 1 至 65535 的整数。');

		if (![ 'nftables', 'iptables' ].includes(cFwMode.value))
			fail('fw_mode', '防火墙模式仅支持 nftables 或 iptables。');

		if (!validStateFile(cStateFile.value.trim()))
			fail('state_file', '状态文件必须位于 /etc/tailscale/ 下的已有目录中，不能使用符号链接。');

		if (firstErrKey) {
			if (advancedKeys.includes(firstErrKey))
				advancedFold.open = true;
			const target = inputMap[firstErrKey];
			if (target && typeof target.focus === 'function')
				target.focus();
			return { ok: false, firstErrKey };
		}
		return { ok: true };
	}

	// 提交后立即清空一次性预认证密钥与重置开关，绝不落盘。
	function clearEphemeral() {
		cAuthKey.value = '';
		cReset._setChecked(false);
		clearError('auth_key');
		notifyDirty();
	}

	// 仅刷新只读提示信息、本地网段快捷按钮与在线出口芯片，绝不覆写表单输入值。
	function updateLiveInfo(st) {
		zoneActive = !!(st && st.access_control && st.access_control.zone_active);
		latestSubnets = UI.array(st && st.local_subnets).filter(Boolean);

		fillSubnetsBtn.disabled = readonly || !latestSubnets.length;
		fillSubnetsBtn.textContent = latestSubnets.length ? '填入本机局域网网段' : '未检测到本地网段';

		// 渲染本机局域网网段快捷芯片
		if (latestSubnets.length) {
			subnetChips.replaceChildren(
				UI.label('span', '检测到：', 'ts-muted'),
				...latestSubnets.map(cidr => {
					const chip = E('button', {
						type: 'button',
						'class': 'ts-chip ts-mono',
						disabled: readonly ? '' : null,
						click: () => {
							if (readonly) return;
							const current = cAdvertiseRoutes.value.split(/[,，]/).map(r => r.trim()).filter(Boolean);
							cAdvertiseRoutes.value = Array.from(new Set(current.concat([ cidr ]))).join(',');
							clearError('advertise_routes');
							notifyDirty();
						}
					}, '+ ' + cidr);
					return chip;
				})
			);
		} else {
			subnetChips.replaceChildren();
		}

		// 渲染防火墙访问控制状态横幅
		const zones = UI.array(st && st.wan_zones);
		const allowed = UI.array(st && st.allowed_wan_zones);
		const partial = allowed.length > 0 && allowed.length < zones.length;
		const conflict = !!(st && st.firewall_conflict);
		fwStatusBanner.className = 'ts-banner' + (conflict ? ' is-err' : (partial ? ' is-warn' : ''));
		fwStatusBanner.textContent = conflict
			? '防火墙冲突：已有同名配置或其他区域绑定了 tailscale0，无法自动接管，请先排查冲突。'
			: '外网区域：' + (zones.join('、') || '未检测到') + ' · ' + UI.campusStatus(st) +
			  (partial ? '（当前仅放行了 ' + allowed.join('、') + '，请开启「组网经本机上网」并保存以放行全部出口）' : '');

		// 渲染在线可用出口节点快捷芯片
		const peers = UI.array(st && st.peers);
		const exitItems = [];
		for (const p of peers) {
			if (!p.online || !p.exit_node_option) continue;
			const ip = UI.addresses(p)[0];
			if (ip) exitItems.push([ ip, UI.hostname(p) + ' (' + ip + ')' ]);
		}
		const snapshot = JSON.stringify(exitItems);
		if (snapshot !== lastExitsSnapshot) {
			lastExitsSnapshot = snapshot;
			if (exitItems.length) {
				const advOn = cAdvertiseExit._input.checked;
				exitChips.replaceChildren(
					UI.label('span', '在线出口：', 'ts-muted'),
					...exitItems.map(([ ip, text ]) => E('button', {
						type: 'button',
						'class': 'ts-chip ts-mono',
						disabled: (readonly || advOn) ? '' : null,
						click: () => {
							if (readonly || cAdvertiseExit._input.checked) return;
							cExitNode.value = ip;
							clearError('exit_node');
							syncExitLinkage('exit');
							notifyDirty();
						}
					}, text))
				);
			} else {
				exitChips.replaceChildren();
			}
		}
	}

	function applyReadonly() {
		Object.values(inputMap).forEach(el => { el.disabled = readonly; });
		[
			cAcceptRoutes, cSnatRoutes, cAcTsToLan, cAcLanToTs, cAcTsToWan, cAcMasq,
			cAdvertiseExit, cExitAllowLan, cAcceptDns, cShieldsUp, cSsh, cReset,
			cAutostart, cLogStdout, cLogStderr
		].forEach(sw => sw._setDisabled(readonly));
		fillSubnetsBtn.disabled = readonly || !latestSubnets.length;
		subnetChips.querySelectorAll('button').forEach(b => { b.disabled = readonly; });
		syncExitLinkage();
	}

	// 将表单重置为服务端最新状态并同步基准线。
	function reset(st) {
		baseline = buildBaseline(st);
		manualMasq = false;
		clearAllErrors();

		cAdvertiseRoutes.value = baseline.network.advertise_routes;
		cAcceptRoutes._setChecked(baseline.network.accept_routes);
		cSnatRoutes._setChecked(baseline.network.snat_subnet_routes);

		cAcTsToLan._setChecked(baseline.access.ac_ts_to_lan);
		cAcLanToTs._setChecked(baseline.access.ac_lan_to_ts);
		cAcTsToWan._setChecked(baseline.access.ac_ts_to_wan);
		cAcMasq._setChecked(baseline.access.ac_masq);

		cAdvertiseExit._setChecked(baseline.network.advertise_exit_node);
		cExitNode.value = baseline.network.exit_node;
		cExitAllowLan._setChecked(baseline.network.exit_node_allow_lan_access);
		cAcceptDns._setChecked(baseline.network.accept_dns);
		cShieldsUp._setChecked(baseline.network.shields_up);
		cSsh._setChecked(baseline.network.ssh);
		cAuthKey.value = '';

		cHostname.value = baseline.network.hostname;
		cLoginServer.value = baseline.network.login_server;
		cAdvertiseTags.value = baseline.network.advertise_tags;
		cNetfilterMode.value = baseline.network.netfilter_mode;
		cReset._setChecked(false);

		cPort.value = String(baseline.daemon.port);
		cFwMode.value = baseline.daemon.fw_mode;
		cStateFile.value = baseline.daemon.state_file;
		cAutostart._setChecked(baseline.daemon.autostart);
		cLogStdout._setChecked(baseline.daemon.log_stdout);
		cLogStderr._setChecked(baseline.daemon.log_stderr);

		updateLiveInfo(st);
		syncNetfilterWarning();
		applyReadonly();
		notifyDirty();
	}

	function syncBaseline(st) {
		baseline = buildBaseline(st);
		notifyDirty();
	}

	function setReadonly(ro) {
		readonly = !!ro;
		applyReadonly();
	}

	// 初始化只读提示与联动状态
	updateLiveInfo(initialStatus);
	syncNetfilterWarning();
	applyReadonly();

	return {
		element,
		validate,
		getPayload,
		isDirty,
		clearEphemeral,
		updateLiveInfo,
		syncBaseline,
		reset,
		setReadonly
	};
}

return baseclass.extend({
	create,
	buildBaseline
});
