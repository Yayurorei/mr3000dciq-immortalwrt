'use strict';
'require baseclass';
'require ui';
'require easytier.api as api';
'require easytier.components as UI';

/* EasyTier 组网与代理设置表单：完整管理 40 项配置字段、模式切换草稿保留与本地校验。 */

var ACCESS_ITEMS = [
	{ key: 'ac_et_to_lan', desc: '允许远端 EasyTier 节点访问本机代理的局域网设备（easytier_ui → lan）。' },
	{ key: 'ac_lan_to_et', desc: '允许局域网设备经本机访问 EasyTier 虚拟网络及远端代理子网（lan → easytier_ui）。' },
	{ key: 'ac_et_to_wan', desc: '允许组网设备经本机访问外网（easytier_ui → wan/cpwan）；用作出口节点时请同时开启「允许本机作为出口节点」。' },
	{ key: 'ac_masq', desc: '对发往 EasyTier 虚拟网卡的流量启用源地址伪装（MASQUERADE）与 MSS 钳制，便于远端设备正常回包。' }
];

var FEATURE_FLAGS = [
	{ key: 'latency_first', desc: '优先选择延迟更低的转发路径，适合对交互时延敏感的场景。' },
	{ key: 'multi_thread', desc: '启用多线程事件循环，提升高吞吐与多节点并发性能（默认开启）。', defaultVal: '1' },
	{ key: 'enable_kcp_proxy', desc: '为经过本机的 TCP 流量启用 KCP 传输优化，改善弱网抖动。' },
	{ key: 'disable_kcp_input', desc: '拒绝来自其他节点的 KCP 接入连接。' },
	{ key: 'disable_relay_kcp', desc: '在中继路径上禁用 KCP 封装，减少额外协议开销。' },
	{ key: 'use_smoltcp', desc: '使用用户态网络协议栈处理子网代理与转发流量。' },
	{ key: 'proxy_forward_by_system', desc: '由系统内核协议栈转发代理子网流量，配合防火墙策略使用。' },
	{ key: 'enable_exit_node', desc: '允许其他组网节点将本机作为出口节点访问外网。' },
	{ key: 'no_tun', desc: '不创建系统虚拟网卡，仅作为中继或 SOCKS5/端口转发节点运行。' },
	{ key: 'disable_p2p', desc: '禁用节点间打洞直连，强制通过中继节点通信。' },
	{ key: 'disable_ipv6', desc: '禁用 IPv6 传输与监听，仅使用 IPv4 组网。' },
	{ key: 'disable_encryption', desc: '关闭虚拟网络流量加密以降低 CPU 占用（仅限可信内网使用）。' }
];

var PROTOCOL_CHOICES = [
	[ '', '自动选择' ],
	[ 'tcp', 'TCP' ],
	[ 'udp', 'UDP' ],
	[ 'ws', 'WebSocket (WS)' ],
	[ 'wss', '加密 WebSocket (WSS)' ],
	[ 'wg', 'WireGuard (WG)' ],
	[ 'quic', 'QUIC' ]
];

var COMPRESSION_CHOICES = [
	[ '', '使用默认设置' ],
	[ 'None', '不压缩（None）' ],
	[ 'Zstd', 'Zstd' ],
	[ 'Lzo', 'Lzo' ]
];

function notify(msg, tone) {
	ui.addNotification(null, E('p', {}, [ UI.text(msg) ]), tone || 'info');
}

function isOn(v, fallback) {
	if (v == null) return fallback === '1';
	return v === '1' || v === 1 || v === true;
}

function modeOf(cfg) {
	return cfg && (cfg.mode === 'toml' || cfg.mode === 'server') ? cfg.mode : 'uci';
}

function portOfPortal(portal) {
	var raw = String(portal || '127.0.0.1:15888').trim();
	return raw.replace(/^127\.0\.0\.1:/, '') || '15888';
}

function hasControlChars(str) {
	return /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/.test(str);
}

function isPort(str) {
	return /^[1-9]\d{0,4}$/.test(str) && Number(str) <= 65535;
}

function isIpv4(str) {
	var m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(str);
	if (!m) return false;
	for (var i = 1; i <= 4; i++)
		if (Number(m[i]) > 255) return false;
	return true;
}

function isCidr4(str) {
	var parts = str.split('/');
	if (parts.length !== 2 || !isIpv4(parts[0])) return false;
	return /^\d{1,2}$/.test(parts[1]) && Number(parts[1]) <= 32;
}

function isIpv4OrCidr(str) {
	return isIpv4(str) || isCidr4(str);
}

function isIpv6OrCidr(str) {
	var parts = str.split('/');
	if (parts.length > 2) return false;
	if (parts.length === 2 && (!/^\d{1,3}$/.test(parts[1]) || Number(parts[1]) > 128))
		return false;
	return /^[0-9A-Fa-f:]+$/.test(parts[0]) && parts[0].indexOf(':') >= 0;
}

function isProxySubnet(str) {
	var parts = str.split('->');
	if (parts.length > 2) return false;
	return isCidr4(parts[0]) && (parts.length === 1 || isCidr4(parts[1]));
}

function isPeerUri(str) {
	return /^(tcp|udp|ws|wss|wg|quic):\/\/\S+$/.test(str);
}

function isServerUri(str) {
	return /^(tcp|udp|ws|wss):\/\/\S+$/.test(str);
}

function isPortForward(str) {
	return /^(tcp|udp):\/\/[^/\s]+\/[^/\s]+$/.test(str);
}

function isWhitelist(str) {
	return /^[A-Za-z0-9._*-]{1,64}$/.test(str);
}

function isDevName(str) {
	return /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,14}$/.test(str);
}

function isMachineId(str) {
	return /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(str);
}

function listOf(v) {
	if (Array.isArray(v))
		return v.map(function(s) { return String(s || '').trim(); }).filter(Boolean);
	if (typeof v === 'string' && v.trim())
		return [ v.trim() ];
	return [];
}

return baseclass.extend({
	// 只说明已保存网卡的匹配结果，避免把轮询结果套到尚未保存的名称上。
	bypassWarning: function(data, dev) {
		var warnings = [];
		if (!data.hnat_bypass_table)
			warnings.push('HNAT 旁路表未启用，请检查 tunnel-hnat-bypass 服务。');
		if (!data.hnat_bypass_covered)
			warnings.push('已保存的网卡 ' + dev + ' 不匹配 tunnel_bypass 的设备规则，HNAT 旁路未覆盖该网卡。请将网卡名加入旁路规则。');
		return warnings.join(' ');
	},

	create: function(initialData, opts) {
		var options = opts || {};
		var readonly = !!options.readonly;
		var onDirty = typeof options.onDirty === 'function' ? options.onDirty : function() {};

		var cfg = (initialData && initialData.config) || {};
		var state = {
			enabled: isOn(cfg.enabled, '0'),
			mode: modeOf(cfg),
			hasSecret: isOn(cfg.network_secret_set, '0'),
			localSubnets: Array.isArray(initialData && initialData.local_subnets)
				? initialData.local_subnets.slice() : [],
			disabled: readonly
		};

		var fieldRows = Object.create(null);
		var focusables = Object.create(null);
		var foldOwner = Object.create(null);
		var textInputs = Object.create(null);
		var listControls = Object.create(null);
		var flagControls = Object.create(null);

		function markDirty() {
			if (!state.disabled) onDirty();
		}

		function clearErrors() {
			Object.keys(fieldRows).forEach(function(k) {
				if (fieldRows[k]._error) fieldRows[k]._error.textContent = '';
			});
			Object.keys(textInputs).forEach(function(k) {
				textInputs[k].classList.remove('is-invalid');
			});
		}

		function setFieldError(key, message) {
			var row = fieldRows[key];
			if (row && row._error) row._error.textContent = message || '';
			if (textInputs[key]) textInputs[key].classList.toggle('is-invalid', !!message);
		}

		function bindInput(key, input, note, foldRef) {
			textInputs[key] = input;
			focusables[key] = input;
			if (foldRef) foldOwner[key] = foldRef;
			input.addEventListener('input', function() {
				setFieldError(key, '');
				markDirty();
			});
			var row = UI.field(api.labels[key], input, note);
			fieldRows[key] = row;
			return row;
		}

		function bindSelect(key, choices, value, note, foldRef) {
			var sel = UI.select(value || '', choices, { disabled: readonly ? '' : null });
			textInputs[key] = sel;
			focusables[key] = sel;
			if (foldRef) foldOwner[key] = foldRef;
			sel.addEventListener('change', function() {
				setFieldError(key, '');
				markDirty();
			});
			var row = UI.field(api.labels[key], sel, note);
			fieldRows[key] = row;
			return row;
		}

		function bindList(key, values, placeholder, note, shortcut, foldRef) {
			var ctrl = UI.listEditor(api.labels[key], values, placeholder, {
				disabled: readonly,
				shortcut: shortcut,
				onChange: function() {
					setFieldError(key, '');
					markDirty();
				}
			});
			listControls[key] = ctrl;
			focusables[key] = ctrl;
			if (foldRef) foldOwner[key] = foldRef;
			var row = UI.field(api.labels[key], ctrl.el, note);
			fieldRows[key] = row;
			return row;
		}

		function makeFlagItem(key, checked, desc) {
			var sw = UI.toggle(checked, function() {
				markDirty();
			}, api.labels[key], readonly);
			flagControls[key] = sw;
			focusables[key] = sw._input;
			return E('div', { 'class': 'et-flag-item' }, [
				sw,
				E('div', { 'class': 'et-muted' }, [ UI.text(desc) ])
			]);
		}

		// ==================== 卡片 1：运行模式与核心连接 ====================
		var modeCtrl = UI.segmented([
			{ value: 'uci', label: '常规模式（UCI）' },
			{ value: 'toml', label: 'TOML 配置文件' },
			{ value: 'server', label: '远程配置服务器' }
		], state.mode, function(nextMode) {
			if (nextMode === state.mode) return;
			state.mode = nextMode;
			clearErrors();
			syncModeVisibility();
			markDirty();
		}, readonly);

		// UCI 模式基础字段
		var networkNameInput = UI.textInput(cfg.network_name || '', {
			placeholder: '例如 my-home-net',
			disabled: readonly ? '' : null
		});
		var secretInput = UI.textInput('', {
			type: 'password',
			autocomplete: 'new-password',
			placeholder: state.hasSecret ? '已设置，留空保持原密钥不变' : '请输入网络密钥',
			disabled: readonly ? '' : null
		});
		var hostnameInput = UI.textInput(cfg.hostname || '', {
			placeholder: '留空使用系统主机名',
			disabled: readonly ? '' : null
		});

		// IPv4 与 DHCP 自动分配开关联动：开启 DHCP 时置空并禁用输入框。
		var ipv4Input = UI.textInput(cfg.ipv4 || '', {
			'class': 'et-mono',
			placeholder: '例如 10.144.144.2 或 10.144.144.2/24',
			disabled: readonly ? '' : null
		});
		var ipv4AutoToggle = UI.toggle(!cfg.ipv4, function(auto) {
			if (auto) ipv4Input.value = '';
			syncIpv4State();
			setFieldError('ipv4', '');
			markDirty();
		}, '自动分配（DHCP）', readonly);
		function syncIpv4State() {
			var auto = ipv4AutoToggle._input.checked;
			ipv4Input.disabled = state.disabled || auto;
			if (auto) ipv4Input.placeholder = '已开启 DHCP 自动分配';
			else ipv4Input.placeholder = '例如 10.144.144.2 或 10.144.144.2/24';
		}
		textInputs.ipv4 = ipv4Input;
		focusables.ipv4 = ipv4Input;
		ipv4Input.addEventListener('input', function() {
			setFieldError('ipv4', '');
			markDirty();
		});
		var ipv4Row = UI.field(api.labels.ipv4, [
			E('div', { 'class': 'et-field-inline' }, [ ipv4Input, ipv4AutoToggle ])
		], '开启自动分配时将留空虚拟 IPv4 并由组网 DHCP 分配；关闭后可填写固定 IPv4 或 CIDR。');
		fieldRows.ipv4 = ipv4Row;
		syncIpv4State();

		var ipv6Input = UI.textInput(cfg.ipv6 || '', {
			'class': 'et-mono',
			placeholder: '例如 fd00::2/64（可选）',
			disabled: readonly ? '' : null
		});
		var externalNodeInput = UI.textInput(cfg.external_node || '', {
			'class': 'et-mono',
			placeholder: '例如 ' + UI.publicPeer,
			disabled: readonly ? '' : null
		});

		var peerRow = bindList('peer', listOf(cfg.peer), UI.publicPeer,
			'支持 tcp://、udp://、ws://、wss://、wg://、quic://。公共节点仅作连通示例，生产建议自建。', {
				label: '添加公共节点模板',
				values: function() { return [ UI.publicPeer ]; },
				onDone: function(added) {
					notify(added.length ? ('已添加公共节点模板：' + UI.publicPeer) : '公共节点模板已存在于列表中。', 'info');
				}
			});

		var uciCoreGroup = E('div', { 'class': 'et-form et-mode-group' }, [
			bindInput('network_name', networkNameInput, '同一虚拟网络中的所有节点须填写相同的网络名称。'),
			bindInput('network_secret', secretInput, '同一虚拟网络的共享密钥；已设置时留空将保留原密钥不变。'),
			bindInput('hostname', hostnameInput, '在虚拟网络中展示的主机名称，留空使用系统主机名。'),
			ipv4Row,
			bindInput('ipv6', ipv6Input, '可选，支持纯 IPv6 地址或带前缀长度。'),
			peerRow,
			bindInput('external_node', externalNodeInput, '可选，用于发现同一虚拟网络中的其他对等节点。')
		]);

		// TOML 模式字段 + 语法校验按钮（直接展示后端返回句，不重复拼接）
		var configFileInput = UI.textInput(cfg.config_file || '', {
			'class': 'et-mono',
			placeholder: '/etc/easytier/config.toml',
			disabled: readonly ? '' : null
		});
		var tomlFeedback = E('div', { 'class': 'et-feedback', role: 'status' });
		var checkTomlBtn = UI.btn('校验 TOML 语法', function() {
			var path = configFileInput.value.trim();
			if (!path) {
				tomlFeedback.className = 'et-feedback is-warn';
				tomlFeedback.textContent = '请先填写 TOML 文件路径。';
				configFileInput.focus();
				return;
			}
			checkTomlBtn.disabled = true;
			tomlFeedback.className = 'et-feedback';
			tomlFeedback.textContent = '正在校验 TOML 配置…';
			return api.check_toml(path).then(function(res) {
				if (configFileInput.value.trim() !== path) return;
				tomlFeedback.className = 'et-feedback ' + (res.ok ? 'is-ok' : 'is-warn');
				tomlFeedback.textContent = res.message || (res.ok ? 'TOML 配置校验通过。' : '校验失败。');
			}, function(err) {
				if (configFileInput.value.trim() !== path) return;
				tomlFeedback.className = 'et-feedback is-err';
				tomlFeedback.textContent = err.message;
			}).finally(function() {
				checkTomlBtn.disabled = state.disabled;
			});
		}, 'is-sm', { disabled: readonly ? '' : null });

		textInputs.config_file = configFileInput;
		focusables.config_file = configFileInput;
		configFileInput.addEventListener('input', function() {
			tomlFeedback.textContent = '';
			setFieldError('config_file', '');
			markDirty();
		});
		var configFileRow = UI.field(api.labels.config_file, [
			E('div', { 'class': 'et-field-inline' }, [ configFileInput, checkTomlBtn ]),
			tomlFeedback
		], '仅允许 /etc/easytier/ 目录下的常规 .toml 文件，不支持符号链接与路径穿越。');
		fieldRows.config_file = configFileRow;

		var tomlGroup = E('div', { 'class': 'et-form et-mode-group' }, [ configFileRow ]);

		// 远程配置服务器模式字段
		var configServerInput = UI.textInput(cfg.config_server || '', {
			'class': 'et-mono',
			placeholder: '例如 tcp://example.org:22020/令牌',
			disabled: readonly ? '' : null
		});
		var machineIdInput = UI.textInput(cfg.machine_id || '', {
			'class': 'et-mono',
			placeholder: '留空由 EasyTier 自动生成',
			disabled: readonly ? '' : null
		});
		var serverGroup = E('div', { 'class': 'et-form et-mode-group' }, [
			bindInput('config_server', configServerInput, '连接 easytier-web 配置服务器，支持 tcp://、udp://、ws://、wss://（IPv6 须加方括号）。'),
			bindInput('machine_id', machineIdInput, '可选，1–64 位字母、数字、点、下划线或短横线，且必须以字母或数字开头。')
		]);

		var coreCard = UI.card('运行模式与核心连接', [
			E('div', { 'class': 'et-form' }, [
				UI.field(api.labels.mode, modeCtrl, '切换模式时将完整保留各模式草稿，仅在保存时按当前模式提交。'),
				uciCoreGroup,
				tomlGroup,
				serverGroup
			])
		]);

		// ==================== 卡片 2：子网代理与防火墙访问控制 ====================
		var proxyExtNote = E('div', { 'class': 'et-banner is-info' }, [
			UI.text('当前处于外部配置模式，子网代理由 TOML 文件或远程服务器托管；下方防火墙访问控制开关仍由本机 OpenWrt（easytier_ui 区域）统一管理。')
		]);

		var proxyRow = bindList('proxy_network', listOf(cfg.proxy_network),
			'192.168.1.0/24 或 192.168.1.0/24->10.10.1.0/24',
			'每行填写一个 IPv4 CIDR 网段；当两端网段冲突时，支持“源网段->目标网段”地址映射。', {
				label: '填入本机局域网网段',
				values: function() { return state.localSubnets; },
				onEmpty: function() { notify('未检测到本机局域网网段，请手动填写。', 'warning'); },
				onDone: function(added) {
					notify(added.length
						? ('已填入本机局域网网段：' + added.join('、'))
						: '探测到的本机局域网网段均已在列表中。', 'info');
				}
			});

		var accessConflictBanner = E('div', { 'class': 'et-banner is-warn', hidden: '' });

		var accessGrid = E('div', { 'class': 'et-flag-grid' }, ACCESS_ITEMS.map(function(item) {
			return makeFlagItem(item.key, isOn(cfg[item.key], '0'), item.desc);
		}));

		var proxyCard = UI.card('子网代理与防火墙访问控制', [
			E('div', { 'class': 'et-form' }, [
				proxyExtNote,
				proxyRow,
				accessConflictBanner,
				UI.field('防火墙访问控制', accessGrid, '修改访问控制后点击底部「保存并应用」或「保存」将自动更新 easytier_ui 专属防火墙区域。')
			])
		]);

		// ==================== 卡片 3：接口、路由与高级选项 ====================
		var advExtNote = E('div', { 'class': 'et-banner is-info' }, [
			UI.text('外部模式下请确保下方「虚拟网卡名」和「本地 RPC 端口」与外部配置文件一致，否则防火墙放行和节点监控将无法正常工作。')
		]);

		var bypassNote = E('div', { 'class': 'et-banner is-warn', role: 'status', hidden: '' });
		var devNameInput = UI.textInput(cfg.dev_name || 'easytier0', {
			'class': 'et-mono',
			placeholder: 'easytier0',
			disabled: readonly ? '' : null
		});
		var rpcPortalInput = UI.textInput(portOfPortal(cfg.rpc_portal), {
			type: 'number',
			min: 1,
			max: 65535,
			'class': 'et-mono',
			placeholder: '15888',
			disabled: readonly ? '' : null
		});

		// 折叠面板 1：监听、路由与转发（仅 UCI 模式显示）
		var routeFold = UI.fold('监听、路由与端口转发（高级）', [], false);
		var socks5Input = UI.textInput(cfg.socks5 || '', {
			type: 'number',
			min: 1,
			max: 65535,
			'class': 'et-mono',
			placeholder: '留空不启用（1–65535）',
			disabled: readonly ? '' : null
		});
		var routeFoldForm = E('div', { 'class': 'et-form' }, [
			bindList('listener', listOf(cfg.listener), 'tcp://0.0.0.0:11010',
				'本机对外监听地址或端口号，例如 tcp://0.0.0.0:11010、udp://0.0.0.0:11010 或纯端口 11010。', null, routeFold),
			bindList('manual_route', listOf(cfg.manual_route), '例如 192.168.20.0/24',
				'手工指定经由虚拟网络转发的目标 IPv4 网段（CIDR）。', null, routeFold),
			bindList('exit_node', listOf(cfg.exit_node), '例如 10.144.144.1',
				'指定作为默认流量出口的远端节点虚拟 IPv4 地址。', null, routeFold),
			bindList('port_forward', listOf(cfg.port_forward), 'tcp://0.0.0.0:8080/10.144.144.2:80',
				'格式为 协议://监听地址:端口/目标地址:端口（支持 tcp/udp）。', null, routeFold),
			bindInput('socks5', socks5Input, '在本机开启 SOCKS5 代理监听的端口号（1–65535），留空不启用。', routeFold),
			bindList('relay_network_whitelist', listOf(cfg.relay_network_whitelist), '例如 office-*',
				'允许借用本机进行流量中继的网络名称或通配符。', null, routeFold)
		]);
		routeFold.querySelector('.et-fold-body').appendChild(routeFoldForm);

		// 折叠面板 2：高级传输、协议与性能开关（仅 UCI 模式显示）
		var transportFold = UI.fold('高级传输协议与特性开关（12 项）', [], false);
		var mtuInput = UI.textInput(cfg.mtu || '', {
			type: 'number',
			min: 1280,
			max: 1500,
			'class': 'et-mono',
			placeholder: '自动协商（1280–1500）',
			disabled: readonly ? '' : null
		});
		var featureGrid = E('div', { 'class': 'et-flag-grid' }, FEATURE_FLAGS.map(function(item) {
			var node = makeFlagItem(item.key, isOn(cfg[item.key], item.defaultVal || '0'), item.desc);
			foldOwner[item.key] = transportFold;
			return node;
		}));
		var transportFoldForm = E('div', { 'class': 'et-form' }, [
			bindSelect('default_protocol', PROTOCOL_CHOICES, cfg.default_protocol || '',
				'节点间优先使用的传输协议，留空由内核自动选择。', transportFold),
			bindSelect('compression', COMPRESSION_CHOICES, cfg.compression || '',
				'虚拟隧道数据包压缩算法，留空使用内核默认策略。', transportFold),
			bindInput('mtu', mtuInput, '虚拟网卡最大传输单元，留空自动协商，允许范围 1280–1500。', transportFold),
			UI.field('特性与性能开关', featureGrid)
		]);
		transportFold.querySelector('.et-fold-body').appendChild(transportFoldForm);

		var advCard = UI.card('接口、路由与高级选项', [
			E('div', { 'class': 'et-form' }, [
				advExtNote,
				bindInput('dev_name', devNameInput, '须与实际虚拟网卡名一致。默认 HNAT 旁路规则能匹配 easytier0，无法匹配 mesh0。保存后会检查匹配结果。'),
				bypassNote,
				bindInput('rpc_portal', rpcPortalInput, '仅绑定本机 127.0.0.1（默认 15888），供 LuCI 查询节点与路由信息。')
			]),
			routeFold,
			transportFold
		]);

		function syncModeVisibility() {
			var isUci = state.mode === 'uci';
			var isToml = state.mode === 'toml';
			var isServer = state.mode === 'server';
			uciCoreGroup.hidden = !isUci;
			tomlGroup.hidden = !isToml;
			serverGroup.hidden = !isServer;
			proxyExtNote.hidden = isUci;
			proxyRow.hidden = !isUci;
			advExtNote.hidden = isUci;
			routeFold.hidden = !isUci;
			transportFold.hidden = !isUci;
		}
		syncModeVisibility();

		// 刷新防火墙冲突/未生效提醒（仅读取运行态 access_control，不覆写用户草稿）
		function updateAccessStatus(ac) {
			var anyChecked = ACCESS_ITEMS.some(function(item) {
				return flagControls[item.key] && flagControls[item.key]._input.checked;
			});
			var status = ac || {};
			var anyActive = !!(status.et_to_lan || status.lan_to_et || status.et_to_wan || status.masq);
			if (anyActive && !status.zone_active) {
				accessConflictBanner.textContent = '检测到防火墙区域 easytier_ui 未生效，可能存在同名区域或设备名冲突，请核对网卡名或防火墙规则。';
				accessConflictBanner.hidden = false;
			}
			else if (state.mode === 'uci' && flagControls.ac_et_to_wan._input.checked && !flagControls.enable_exit_node._input.checked) {
				accessConflictBanner.textContent = '提示：已勾选「组网访问外网」，若希望其他节点将本机作为出口节点，请同时在下方高级开关中开启「允许本机作为出口节点」。';
				accessConflictBanner.hidden = false;
			}
			else if (anyChecked && !status.zone_active && state.enabled) {
				accessConflictBanner.textContent = '当前防火墙访问控制尚未生效，请点击底部「保存并应用」同步 easytier_ui 防火墙规则。';
				accessConflictBanner.hidden = false;
			}
			else {
				accessConflictBanner.hidden = true;
			}
		}

		// 当访问控制或出口节点开关变化时即时刷新提醒
		if (flagControls.ac_et_to_wan && flagControls.enable_exit_node) {
			flagControls.ac_et_to_wan._input.addEventListener('change', function() { updateAccessStatus(lastAc); });
			flagControls.enable_exit_node._input.addEventListener('change', function() { updateAccessStatus(lastAc); });
		}
		var lastAc = (initialData && initialData.access_control) || {};
		updateAccessStatus(lastAc);

		function focusField(key) {
			if (foldOwner[key]) foldOwner[key].open = true;
			var target = focusables[key];
			if (!target) return;
			if (typeof target.focus === 'function') target.focus();
		}

		function fail(key, msg) {
			setFieldError(key, msg);
			focusField(key);
			return { error: msg, field: key };
		}

		// 校验并构造后端 api.save() 载荷（只提交当前模式与通用字段，不破坏另一模式草稿）
		function validateAndBuild() {
			clearErrors();

			var devName = devNameInput.value.trim() || 'easytier0';
			if (!isDevName(devName))
				return fail('dev_name', '虚拟网卡名仅支持 1–15 位字母、数字、下划线、点或短横线。');

			var rpcPort = rpcPortalInput.value.trim() || '15888';
			if (!isPort(rpcPort))
				return fail('rpc_portal', '本地 RPC 端口应为 1–65535 之间的整数。');

			var payload = {
				mode: state.mode,
				enabled: state.enabled ? '1' : '0',
				dev_name: devName,
				rpc_portal: '127.0.0.1:' + rpcPort
			};

			ACCESS_ITEMS.forEach(function(item) {
				payload[item.key] = flagControls[item.key]._input.checked ? '1' : '0';
			});

			if (state.mode === 'toml') {
				var cf = configFileInput.value.trim();
				if (!cf) return fail('config_file', '请填写 TOML 文件路径。');
				if (hasControlChars(cf) || cf.indexOf('/etc/easytier/') !== 0 || cf.slice(-5) !== '.toml' || cf.indexOf('..') >= 0)
					return fail('config_file', '路径须位于 /etc/easytier/ 目录下并以 .toml 结尾。');
				payload.config_file = cf;
				return { payload: payload };
			}

			if (state.mode === 'server') {
				var cs = configServerInput.value.trim();
				var mid = machineIdInput.value.trim();
				if (!cs) return fail('config_server', '请填写配置服务器地址。');
				if (hasControlChars(cs) || !isServerUri(cs))
					return fail('config_server', '服务器地址须以 tcp://、udp://、ws:// 或 wss:// 开头。');
				if (mid && !isMachineId(mid))
					return fail('machine_id', '机器标识仅支持 1–64 位字母、数字、点、下划线或短横线，且须以字母或数字开头。');
				payload.config_server = cs;
				payload.machine_id = mid;
				return { payload: payload };
			}

			// UCI 模式完整校验
			var netName = networkNameInput.value;
			var netSecret = secretInput.value;
			var keepSecret = !!(state.hasSecret && netSecret === '');

			if (hasControlChars(netName))
				return fail('network_name', '网络名称不能包含控制字符。');
			if (state.enabled && !netName.trim())
				return fail('network_name', '启用 EasyTier 时请填写网络名称。');

			if (hasControlChars(netSecret))
				return fail('network_secret', '网络密钥不能包含控制字符。');
			if (state.enabled && !netSecret && !keepSecret)
				return fail('network_secret', '启用 EasyTier 时请填写网络密钥。');

			var host = hostnameInput.value.trim();
			if (host && hasControlChars(host))
				return fail('hostname', '节点主机名不能包含控制字符。');

			var ipv4 = ipv4AutoToggle._input.checked ? '' : ipv4Input.value.trim();
			if (ipv4 && !isIpv4OrCidr(ipv4))
				return fail('ipv4', '虚拟 IPv4 格式无效，请填写 IPv4 地址或 CIDR（如 10.144.144.2）。');

			var ipv6 = ipv6Input.value.trim();
			if (ipv6 && !isIpv6OrCidr(ipv6))
				return fail('ipv6', '虚拟 IPv6 格式无效，请填写合法 IPv6 地址或带前缀长度。');

			var extNode = externalNodeInput.value.trim();
			if (extNode && (hasControlChars(extNode) || !isPeerUri(extNode)))
				return fail('external_node', '公共发现节点须以 tcp://、udp://、ws://、wss://、wg:// 或 quic:// 开头。');

			var peers = listControls.peer.read();
			for (var i = 0; i < peers.length; i++) {
				if (hasControlChars(peers[i]) || !isPeerUri(peers[i]))
					return fail('peer', '初始对等节点须以 tcp://、udp://、ws://、wss://、wg:// 或 quic:// 开头。');
			}

			var proxies = listControls.proxy_network.read();
			for (i = 0; i < proxies.length; i++) {
				if (hasControlChars(proxies[i]) || !isProxySubnet(proxies[i]))
					return fail('proxy_network', '子网代理须为 IPv4 CIDR 网段，或“源CIDR->目标CIDR”格式。');
			}

			var listeners = listControls.listener.read();
			for (i = 0; i < listeners.length; i++) {
				if (hasControlChars(listeners[i]) || (!isPort(listeners[i]) && !isPeerUri(listeners[i])))
					return fail('listener', '监听地址须为 1–65535 端口或以 tcp://、udp://、ws://、wss://、wg://、quic:// 开头。');
			}

			var routes = listControls.manual_route.read();
			for (i = 0; i < routes.length; i++) {
				if (!isCidr4(routes[i]))
					return fail('manual_route', '手动路由须为合法 IPv4 CIDR 网段（如 192.168.20.0/24）。');
			}

			var exits = listControls.exit_node.read();
			for (i = 0; i < exits.length; i++) {
				if (!isIpv4(exits[i]))
					return fail('exit_node', '出口节点须为合法虚拟 IPv4 地址（不含掩码）。');
			}

			var forwards = listControls.port_forward.read();
			for (i = 0; i < forwards.length; i++) {
				if (hasControlChars(forwards[i]) || !isPortForward(forwards[i]))
					return fail('port_forward', '端口转发规则格式应为 tcp://监听地址:端口/目标地址:端口 或 udp://...');
			}

			var socks5 = socks5Input.value.trim();
			if (socks5 && !isPort(socks5))
				return fail('socks5', 'SOCKS5 端口应为 1–65535 之间的整数。');

			var whitelist = listControls.relay_network_whitelist.read();
			for (i = 0; i < whitelist.length; i++) {
				if (!isWhitelist(whitelist[i]))
					return fail('relay_network_whitelist', '白名单项仅支持 1–64 位字母、数字、点、下划线、短横线或星号。');
			}

			var mtu = mtuInput.value.trim();
			if (mtu && (!/^\d+$/.test(mtu) || Number(mtu) < 1280 || Number(mtu) > 1500))
				return fail('mtu', 'MTU 须为 1280–1500 之间的整数。');

			payload.network_name = netName;
			payload.network_secret = netSecret;
			payload.keep_secret = keepSecret;
			payload.hostname = host;
			payload.ipv4 = ipv4;
			payload.ipv6 = ipv6;
			payload.external_node = extNode;
			payload.peer = peers;
			payload.proxy_network = proxies;
			payload.listener = listeners;
			payload.manual_route = routes;
			payload.exit_node = exits;
			payload.port_forward = forwards;
			payload.socks5 = socks5;
			payload.relay_network_whitelist = whitelist;
			payload.default_protocol = textInputs.default_protocol.value;
			payload.compression = textInputs.compression.value;
			payload.mtu = mtu;

			FEATURE_FLAGS.forEach(function(item) {
				payload[item.key] = flagControls[item.key]._input.checked ? '1' : '0';
			});

			return { payload: payload };
		}

		// 从后端配置完整重置表单草稿（仅在用户点击「重置」时调用）
		function reset(nextCfg) {
			var src = nextCfg || {};
			clearErrors();
			tomlFeedback.textContent = '';
			state.enabled = isOn(src.enabled, '0');
			state.mode = modeOf(src);
			state.hasSecret = isOn(src.network_secret_set, '0');

			modeCtrl._setValue(state.mode);
			networkNameInput.value = src.network_name || '';
			secretInput.value = '';
			secretInput.placeholder = state.hasSecret ? '已设置，留空保持原密钥不变' : '请输入网络密钥';
			hostnameInput.value = src.hostname || '';
			ipv4Input.value = src.ipv4 || '';
			ipv4AutoToggle._setChecked(!src.ipv4);
			syncIpv4State();
			ipv6Input.value = src.ipv6 || '';
			externalNodeInput.value = src.external_node || '';
			configFileInput.value = src.config_file || '';
			configServerInput.value = src.config_server || '';
			machineIdInput.value = src.machine_id || '';
			devNameInput.value = src.dev_name || 'easytier0';
			rpcPortalInput.value = portOfPortal(src.rpc_portal);
			socks5Input.value = src.socks5 || '';
			textInputs.default_protocol.value = src.default_protocol || '';
			textInputs.compression.value = src.compression || '';
			mtuInput.value = src.mtu || '';

			Object.keys(listControls).forEach(function(k) {
				listControls[k].setValues(listOf(src[k]));
			});
			ACCESS_ITEMS.forEach(function(item) {
				flagControls[item.key]._setChecked(isOn(src[item.key], '0'));
			});
			FEATURE_FLAGS.forEach(function(item) {
				flagControls[item.key]._setChecked(isOn(src[item.key], item.defaultVal || '0'));
			});

			syncModeVisibility();
			updateAccessStatus(lastAc);
		}

		// 提交成功后清理明文密钥并更新“已设置”状态
		function committed(payload) {
			if (payload && payload.mode === 'uci') {
				state.hasSecret = !!(payload.network_secret || payload.keep_secret);
				secretInput.value = '';
				secretInput.placeholder = state.hasSecret ? '已设置，留空保持原密钥不变' : '请输入网络密钥';
			}
		}

		function setDisabled(off) {
			state.disabled = !!(readonly || off);
			modeCtrl._setDisabled(state.disabled);
			checkTomlBtn.disabled = state.disabled;
			ipv4AutoToggle._setDisabled(state.disabled);
			Object.keys(textInputs).forEach(function(k) {
				if (k !== 'ipv4') textInputs[k].disabled = state.disabled;
			});
			syncIpv4State();
			Object.keys(listControls).forEach(function(k) {
				listControls[k].setDisabled(state.disabled);
			});
			Object.keys(flagControls).forEach(function(k) {
				flagControls[k]._setDisabled(state.disabled);
			});
		}

		var el = E('div', { 'class': 'et-pane' }, [
			coreCard,
			proxyCard,
			advCard
		]);

		return {
			el: el,
			setEnabled: function(v) {
				state.enabled = !!v;
				updateAccessStatus(lastAc);
			},
			getEnabled: function() { return state.enabled; },
			setDisabled: setDisabled,
			updateBypassWarning: function(message) {
				bypassNote.textContent = message;
				bypassNote.hidden = !message;
			},
			updateSubnets: function(subnets) {
				state.localSubnets = Array.isArray(subnets)
					? subnets.filter(function(s) { return typeof s === 'string' && s.trim(); })
					: [];
			},
			updateAccessStatus: function(ac) {
				lastAc = ac || {};
				updateAccessStatus(lastAc);
			},
			reset: reset,
			committed: committed,
			validateAndBuild: validateAndBuild,
			focusField: focusField,
			setFieldError: setFieldError
		};
	}
});
