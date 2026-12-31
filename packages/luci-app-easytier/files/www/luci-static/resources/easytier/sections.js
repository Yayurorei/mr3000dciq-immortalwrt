'use strict';
'require baseclass';
'require form';
'require ui';
'require easytier.api as api';

var PUBLIC_PEER = 'tcp://public.easytier.top:11010';
var ACCESS_KEYS = [ 'ac_et_to_lan', 'ac_lan_to_et', 'ac_et_to_wan', 'ac_masq' ];
var LIST_KEYS = [
	'peer', 'proxy_network', 'listener', 'exit_node',
	'manual_route', 'port_forward', 'relay_network_whitelist'
];
var UCI_TEXT_KEYS = [
	'ipv4', 'ipv6', 'external_node', 'hostname',
	'default_protocol', 'compression', 'mtu', 'socks5'
];

// 全部 12 项 EasyTier 2.7.2 特性开关及其说明。
var FEATURE_FLAGS = [
	{ key: 'latency_first', desc: '优先选择延迟更低的转发路径，适合对交互时延敏感的场景。' },
	{ key: 'enable_kcp_proxy', desc: '为经过本机的 TCP 流量启用 KCP 传输优化，改善弱网抖动。' },
	{ key: 'disable_kcp_input', desc: '拒绝来自其他节点的 KCP 接入连接。' },
	{ key: 'disable_relay_kcp', desc: '在中继路径上禁用 KCP 封装，减少额外协议开销。' },
	{ key: 'use_smoltcp', desc: '使用用户态网络协议栈处理子网代理与转发流量。' },
	{ key: 'no_tun', desc: '不创建系统虚拟网卡，仅作为中继或 SOCKS5/端口转发节点运行。' },
	{ key: 'disable_p2p', desc: '禁用节点间打洞直连，强制通过中继节点通信。' },
	{ key: 'enable_exit_node', desc: '允许其他组网节点将本机作为出口节点访问外网。' },
	{ key: 'proxy_forward_by_system', desc: '由系统内核协议栈转发代理子网流量，配合防火墙策略使用。' },
	{ key: 'disable_ipv6', desc: '禁用 IPv6 传输与监听，仅使用 IPv4 组网。' },
	{ key: 'disable_encryption', desc: '关闭虚拟网络流量加密以降低 CPU 占用（仅限可信内网使用）。' },
	{ key: 'multi_thread', desc: '启用多线程事件循环，提升高吞吐与多节点并发性能（默认开启）。', defaultVal: '1' }
];

function modeOf(config) {
	return config && (config.mode === 'toml' || config.mode === 'server') ? config.mode : 'uci';
}

function flagValue(value, fallback) {
	if (value == null) return fallback || '0';
	return (value === '1' || value === 1 || value === true) ? '1' : '0';
}

function listValue(value) {
	if (Array.isArray(value))
		return value.map(function(item) { return String(item || '').trim(); }).filter(Boolean);
	if (typeof value === 'string' && value.trim())
		return [ value.trim() ];
	return [];
}

function portOfPortal(portal) {
	var raw = String(portal || '127.0.0.1:15888').trim();
	return raw.replace(/^127\.0\.0\.1:/, '') || '15888';
}

function isPort(str) {
	return /^[1-9]\d{0,4}$/.test(str) && Number(str) <= 65535;
}

function isCidr4(str) {
	var m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(str);
	if (!m) return false;
	for (var i = 1; i <= 4; i++)
		if (Number(m[i]) > 255) return false;
	return Number(m[5]) <= 32;
}

function isProxySubnet(str) {
	var parts = str.split('->');
	if (parts.length > 2) return false;
	return isCidr4(parts[0]) && (parts.length === 1 || isCidr4(parts[1]));
}

function hasControlChars(str) {
	return /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/.test(str);
}

// 兼容 ui.DynamicList 单项校验与表单提交数组校验两种调用方式。
function validateList(predicate, message) {
	return function(section_id, value) {
		if (value == null || value === '')
			return true;
		var items = Array.isArray(value) ? value : [ value ];
		for (var i = 0; i < items.length; i++) {
			var item = String(items[i] || '').trim();
			if (!item) continue;
			if (hasControlChars(item) || !predicate(item))
				return message;
		}
		return true;
	};
}

// 将后端 status.config 映射为 form.JSONMap 使用的平面数据模型。
function configToModel(config) {
	var src = config || {};
	var model = {
		enabled: flagValue(src.enabled, '0'),
		mode: modeOf(src),
		network_name: typeof src.network_name === 'string' ? src.network_name : '',
		// 后端不会回传密钥明文，输入框始终保持为空。
		network_secret: '',
		config_file: typeof src.config_file === 'string' ? src.config_file : '',
		config_server: typeof src.config_server === 'string' ? src.config_server : '',
		machine_id: typeof src.machine_id === 'string' ? src.machine_id : '',
		dev_name: typeof src.dev_name === 'string' && src.dev_name ? src.dev_name : 'easytier0',
		rpc_portal: portOfPortal(src.rpc_portal)
	};

	UCI_TEXT_KEYS.forEach(function(key) {
		model[key] = typeof src[key] === 'string' ? src[key] : '';
	});
	LIST_KEYS.forEach(function(key) {
		model[key] = listValue(src[key]);
	});
	FEATURE_FLAGS.forEach(function(item) {
		model[item.key] = flagValue(src[item.key], item.defaultVal || '0');
	});
	ACCESS_KEYS.forEach(function(key) {
		model[key] = flagValue(src[key], '0');
	});
	return model;
}

// 原地刷新 JSONMap 数据对象，跳过 CBIJSONConfig 内部元数据键（.name/.type 等）。
function syncModel(target, config) {
	var next = configToModel(config);
	Object.keys(target).forEach(function(key) {
		if (key.charAt(0) !== '.' && !Object.prototype.hasOwnProperty.call(next, key))
			delete target[key];
	});
	Object.assign(target, next);
}

// 按当前配置方式精准组装保存载荷，不把其他模式的草稿误写入 UCI。
function buildPayload(model, state) {
	var mode = modeOf(model);
	var enabled = flagValue(model.enabled, '0');
	var rpcPort = portOfPortal(model.rpc_portal);
	if (!isPort(rpcPort))
		return { error: '本地 RPC 端口应为 1–65535 之间的整数。', field: 'rpc_portal' };

	var payload = {
		mode: mode,
		enabled: enabled,
		dev_name: String(model.dev_name || '').trim() || 'easytier0',
		rpc_portal: '127.0.0.1:' + rpcPort
	};

	ACCESS_KEYS.forEach(function(key) {
		payload[key] = flagValue(model[key], '0');
	});

	if (mode === 'toml') {
		payload.config_file = String(model.config_file || '').trim();
		if (!payload.config_file)
			return { error: '请填写 TOML 文件路径。', field: 'config_file' };
		return { payload: payload };
	}

	if (mode === 'server') {
		payload.config_server = String(model.config_server || '').trim();
		payload.machine_id = String(model.machine_id || '').trim();
		if (!payload.config_server)
			return { error: '请填写配置服务器地址。', field: 'config_server' };
		return { payload: payload };
	}

	// 常规 UCI 模式：启用时强校验网络名称与网络密钥（已保存过密钥可留空沿用）。
	var netName = String(model.network_name || '');
	var netSecret = String(model.network_secret || '');
	var keepSecret = !!(state.hasSecret && netSecret === '');

	if (enabled === '1' && !netName.trim())
		return { error: '启用 EasyTier 时请填写网络名称。', field: 'network_name' };
	if (enabled === '1' && !netSecret && !keepSecret)
		return { error: '启用 EasyTier 时请填写网络密钥。', field: 'network_secret' };

	payload.network_name = netName;
	payload.network_secret = netSecret;
	payload.keep_secret = keepSecret;

	UCI_TEXT_KEYS.forEach(function(key) {
		payload[key] = String(model[key] || '').trim();
	});
	LIST_KEYS.forEach(function(key) {
		payload[key] = listValue(model[key]);
	});
	FEATURE_FLAGS.forEach(function(item) {
		payload[item.key] = flagValue(model[item.key], item.defaultVal || '0');
	});

	return { payload: payload };
}

// 向原生 ui.DynamicList 去重追加条目，不覆盖用户已手工编辑的内容。
function appendToDynamicList(opt, section_id, items) {
	var widget = opt.getUIElement(section_id);
	if (!widget) return [];
	var current = listValue(widget.getValue());
	var added = [];
	items.forEach(function(raw) {
		var val = String(raw || '').trim();
		if (val && current.indexOf(val) < 0 && added.indexOf(val) < 0)
			added.push(val);
	});
	if (!added.length) return [];

	// OpenWrt 25.12 ui.DynamicList.addItem 首参为容器 DOM，直接用 setValue 安全追加。
	if (typeof widget.setValue === 'function') {
		widget.setValue(current.concat(added));
	}
	else if (typeof widget.addItem === 'function' && widget.node) {
		added.forEach(function(val) {
			widget.addItem(widget.node, val, val, true);
		});
	}
	if (typeof widget.triggerValidation === 'function')
		widget.triggerValidation();
	return added;
}

// 挂载实时只读面板到原生 s.tab() 中，避免覆盖或干扰表单校验。
function mountLivePanel(section, tab, name, node) {
	var o = section.taboption(tab, form.DummyValue, name);
	o.render = function() { return node; };
	o.parse = function() {};
	o.write = function() {};
	o.remove = function() {};
	return o;
}

function notify(message, type) {
	ui.addNotification(null, E('p', {}, [ document.createTextNode(message) ]), type || 'info');
}

function buildMap(initialData, state, panels) {
	var mapData = { main: configToModel(initialData.config) };
	var m = new form.JSONMap(mapData, 'EasyTier', '轻量级去中心化异地组网与子网代理配置，支持常规 UCI 参数、自定义 TOML 与远程配置服务器。');
	m.readonly = !L.hasViewPermission();

	var s = m.section(form.NamedSection, 'main', 'easytier', '组网配置');
	s.anonymous = true;
	s.addremove = false;

	s.tab('general', '常规与组网');
	s.tab('proxy', '子网代理与访问控制');
	s.tab('advanced', '高级网络与性能');
	s.tab('topology', '节点与路由');
	s.tab('diagnostics', '接口与日志');

	var optionMap = Object.create(null);
	var optionTabs = Object.create(null);
	function addOption(tab, typeCls, key, title, description) {
		var o = s.taboption(tab, typeCls, key, title, description);
		// 保留非激活 mode 下的表单草稿，避免 parse() 在隐藏态调用 remove() 抹除另一模式配置。
		o.retain = true;
		optionMap[key] = o;
		optionTabs[key] = tab;
		return o;
	}

	// ==================== 1. 常规与组网 ====================
	var o = addOption('general', form.Flag, 'enabled', '启用 EasyTier', '开启后将按下方配置启动组网服务并同步防火墙规则。');
	o.rmempty = false;
	o.default = '0';

	o = addOption('general', form.ListValue, 'mode', api.labels.mode, '选择组网参数来源；切换方式不会丢失原有常规参数草稿。');
	o.value('uci', '常规参数（UCI）');
	o.value('toml', '自定义 TOML 文件');
	o.value('server', '远程配置服务器');
	o.default = 'uci';
	o.rmempty = false;

	o = addOption('general', form.Value, 'network_name', api.labels.network_name, '同一虚拟网络中的所有节点需填写相同的网络名称。');
	o.depends('mode', 'uci');
	o.placeholder = '例如 my-home-net';
	o.optional = true;
	o.rmempty = true;
	o.validate = function(section_id, value) {
		if (value && hasControlChars(value)) return '网络名称不能包含控制字符。';
		return true;
	};

	var secretOpt = addOption('general', form.Value, 'network_secret', api.labels.network_secret, '同一虚拟网络的共享密钥；已设置时留空将保留原密钥不变。');
	secretOpt.depends('mode', 'uci');
	secretOpt.password = true;
	secretOpt.optional = true;
	secretOpt.rmempty = true;
	secretOpt.placeholder = state.hasSecret ? '已设置，留空保持原密钥不变' : '请输入网络密钥';
	secretOpt.validate = function(section_id, value) {
		if (value && hasControlChars(value)) return '网络密钥不能包含控制字符。';
		return true;
	};

	o = addOption('general', form.Value, 'ipv4', api.labels.ipv4, '留空时通过组网 DHCP 自动分配；可填写固定 IPv4 或带掩码地址（如 10.144.144.2）。');
	o.depends('mode', 'uci');
	o.datatype = 'ip4addr';
	o.optional = true;
	o.placeholder = '留空自动分配（DHCP）';

	o = addOption('general', form.Value, 'ipv6', api.labels.ipv6, '可选，支持纯地址或带前缀长度（如 fd00::2/64）。');
	o.depends('mode', 'uci');
	o.datatype = 'ip6addr';
	o.optional = true;
	o.placeholder = '例如 fd00::2/64';

	var peerOpt = addOption('general', form.DynamicList, 'peer', api.labels.peer, '连接到的对等或公共中继节点地址，支持 tcp://、udp://、ws://、wss://、wg://、quic://。');
	peerOpt.depends('mode', 'uci');
	peerOpt.placeholder = PUBLIC_PEER;
	peerOpt.optional = true;
	peerOpt.validate = validateList(
		function(v) { return /^(tcp|udp|ws|wss|wg|quic):\/\/\S+$/.test(v); },
		'节点地址须以 tcp://、udp://、ws://、wss://、wg:// 或 quic:// 开头。'
	);

	o = s.taboption('general', form.Button, '_add_public_peer', '快捷节点模板', '公共节点仅作连通性示例，生产环境建议自建节点或按需修改。');
	o.depends('mode', 'uci');
	o.inputtitle = '添加公共节点模板';
	o.inputstyle = 'action';
	o.onclick = function(ev, section_id) {
		var added = appendToDynamicList(peerOpt, section_id, [ PUBLIC_PEER ]);
		if (added.length)
			notify('已添加公共节点模板：' + PUBLIC_PEER, 'info');
		else
			notify('公共节点模板已存在于列表中。', 'info');
	};

	o = addOption('general', form.Value, 'external_node', api.labels.external_node, '可选，用于发现同一虚拟网络中的其他对等节点。');
	o.depends('mode', 'uci');
	o.placeholder = '例如 ' + PUBLIC_PEER;
	o.optional = true;
	o.validate = function(section_id, value) {
		if (!value) return true;
		if (hasControlChars(value) || !/^(tcp|udp|ws|wss|wg|quic):\/\/\S+$/.test(value.trim()))
			return '公共发现节点须以 tcp://、udp://、ws://、wss://、wg:// 或 quic:// 开头。';
		return true;
	};

	var configFileOpt = addOption('general', form.Value, 'config_file', api.labels.config_file, '仅允许 /etc/easytier/ 目录下的常规 .toml 文件，不支持符号链接与路径穿越。');
	configFileOpt.depends('mode', 'toml');
	configFileOpt.placeholder = '/etc/easytier/config.toml';
	configFileOpt.rmempty = false;
	configFileOpt.validate = function(section_id, value) {
		var v = String(value || '').trim();
		if (!v) return '请填写 TOML 文件路径。';
		if (hasControlChars(v) || v.indexOf('/etc/easytier/') !== 0 || v.slice(-5) !== '.toml' || v.indexOf('..') >= 0)
			return '路径须位于 /etc/easytier/ 目录下并以 .toml 结尾。';
		return true;
	};

	var tomlFeedback = E('span', { 'class': 'et-feedback', 'role': 'status' });
	var checkTomlBtn = s.taboption('general', form.Button, '_check_toml', 'TOML 语法校验', '调用 easytier-core --check-config 校验配置文件语法与参数合法性。');
	checkTomlBtn.depends('mode', 'toml');
	checkTomlBtn.inputtitle = '校验 TOML 语法';
	checkTomlBtn.inputstyle = 'action';
	checkTomlBtn.onclick = function(ev, section_id) {
		var path = String(configFileOpt.formvalue(section_id) || '').trim();
		if (!path) {
			tomlFeedback.className = 'et-feedback et-warn';
			tomlFeedback.textContent = '请先填写 TOML 文件路径。';
			notify('请先填写 TOML 文件路径。', 'warning');
			return;
		}
		tomlFeedback.className = 'et-feedback';
		tomlFeedback.textContent = '正在校验 TOML 配置…';
		return api.check_toml(path).then(function(result) {
			var current = String(configFileOpt.formvalue(section_id) || '').trim();
			if (current !== path) return;
			var msg = result.message || (result.ok ? 'TOML 配置校验通过。' : '校验失败。');
			tomlFeedback.className = 'et-feedback ' + (result.ok ? 'et-good' : 'et-warn');
			tomlFeedback.textContent = msg;
			notify(msg, result.ok ? 'info' : 'warning');
		}, function(err) {
			tomlFeedback.className = 'et-feedback et-warn';
			tomlFeedback.textContent = err.message;
			notify(err.message, 'danger');
		});
	};
	// 在校验按钮下方展示即时校验反馈。
	var origBtnRender = checkTomlBtn.renderWidget;
	checkTomlBtn.renderWidget = function(section_id, option_index, cfgvalue) {
		var node = origBtnRender.call(this, section_id, option_index, cfgvalue);
		return E('div', {}, [ node, tomlFeedback ]);
	};

	o = addOption('general', form.Value, 'config_server', api.labels.config_server, '连接 easytier-web 配置服务器，支持 tcp://、udp://、ws://、wss://（IPv6 须加方括号）。');
	o.depends('mode', 'server');
	o.placeholder = '例如 tcp://example.org:22020/令牌';
	o.rmempty = false;
	o.validate = function(section_id, value) {
		var v = String(value || '').trim();
		if (!v) return '请填写配置服务器地址。';
		if (hasControlChars(v) || !/^(tcp|udp|ws|wss):\/\/\S+$/.test(v))
			return '服务器地址须以 tcp://、udp://、ws:// 或 wss:// 开头。';
		return true;
	};

	o = addOption('general', form.Value, 'machine_id', api.labels.machine_id, '可选，用于向配置服务器识别本机的唯一标识（最多 64 个字母、数字、点、下划线或短横线）。');
	o.depends('mode', 'server');
	o.placeholder = '留空由 EasyTier 自动生成';
	o.optional = true;
	o.validate = function(section_id, value) {
		if (!value) return true;
		if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value.trim()))
			return '机器标识仅支持 1–64 位字母、数字、点、下划线或短横线，且需以字母或数字开头。';
		return true;
	};

	// ==================== 2. 子网代理与访问控制 ====================
	o = s.taboption('proxy', form.DummyValue, '_proxy_ext_note', '子网代理说明');
	o.depends('mode', 'toml');
	o.depends('mode', 'server');
	o.cfgvalue = function() {
		return '当前处于外部配置模式，子网代理由 TOML 文件或远程配置服务器管理；下方开关用于控制本机 OpenWrt 独立防火墙区域（easytier_ui）的访问策略。';
	};

	var proxyOpt = addOption('proxy', form.DynamicList, 'proxy_network', api.labels.proxy_network, '每行填写一个 IPv4 网段（CIDR）；当两端网段冲突时，支持“源网段->目标网段”地址映射。');
	proxyOpt.depends('mode', 'uci');
	proxyOpt.placeholder = '192.168.1.0/24 或 192.168.1.0/24->10.10.1.0/24';
	proxyOpt.optional = true;
	proxyOpt.validate = validateList(isProxySubnet, '请填写合法 IPv4 CIDR 网段，或“源CIDR->目标CIDR”格式。');

	o = s.taboption('proxy', form.Button, '_fill_local_subnets', '自动探测局域网网段', '从本机防火墙 lan 区域已上线接口读取 IPv4 网段并填入上方代理列表。');
	o.depends('mode', 'uci');
	o.inputtitle = '填入本机局域网网段';
	o.inputstyle = 'action';
	o.onclick = function(ev, section_id) {
		var subnets = state.localSubnets || [];
		if (!subnets.length) {
			notify('未检测到本机局域网网段，请手动填写。', 'warning');
			return;
		}
		var added = appendToDynamicList(proxyOpt, section_id, subnets);
		if (added.length)
			notify('已填入本机局域网网段：' + added.join('、'), 'info');
		else
			notify('探测到的本机局域网网段均已在列表中。', 'info');
	};

	var accessDescriptions = {
		ac_et_to_lan: '允许远端 EasyTier 节点访问本机代理的局域网设备（easytier_ui → lan）。',
		ac_lan_to_et: '允许局域网设备经本机访问 EasyTier 虚拟网络及远端代理子网（lan → easytier_ui）。',
		ac_et_to_wan: '允许组网设备经本机访问外网（easytier_ui → wan/cpwan）；用作出口节点时请同时启用「允许本机作为出口节点」。',
		ac_masq: '对发往 EasyTier 虚拟网卡的流量启用源地址伪装（MASQUERADE）与 MSS 钳制，便于远端设备正常回包。'
	};
	ACCESS_KEYS.forEach(function(key) {
		var flag = addOption('proxy', form.Flag, key, api.labels[key], accessDescriptions[key]);
		flag.rmempty = false;
		flag.default = '0';
	});

	// ==================== 3. 高级网络与性能 ====================
	o = s.taboption('advanced', form.DummyValue, '_adv_ext_note', '外部模式提示');
	o.depends('mode', 'toml');
	o.depends('mode', 'server');
	o.cfgvalue = function() {
		return '当前处于外部配置模式，其余高级网络参数由 TOML 文件或远程服务器托管；请确保下方「虚拟网卡名」和「本地 RPC 端口」与外部配置一致，以便防火墙与状态监控正常工作。';
	};

	o = addOption('advanced', form.Value, 'hostname', api.labels.hostname, '在虚拟网络中展示的主机名称，留空使用系统主机名。');
	o.depends('mode', 'uci');
	o.placeholder = '留空使用系统主机名';
	o.optional = true;
	o.validate = function(section_id, value) {
		if (value && hasControlChars(value)) return '节点主机名不能包含控制字符。';
		return true;
	};

	// dev_name 与 rpc_portal 在全部三种配置模式下均需要可见可编辑。
	o = addOption('advanced', form.Value, 'dev_name', api.labels.dev_name, '用于创建和绑定 easytier_ui 防火墙区域及接口监控，须与实际虚拟网卡名一致。');
	o.placeholder = 'easytier0';
	o.default = 'easytier0';
	o.optional = true;
	o.validate = function(section_id, value) {
		if (!value) return true;
		if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,14}$/.test(value.trim()))
			return '虚拟网卡名仅支持 1–15 位字母、数字、下划线、点或短横线。';
		return true;
	};

	o = addOption('advanced', form.DynamicList, 'listener', api.labels.listener, '本机对外监听地址或端口号，例如 tcp://0.0.0.0:11010、udp://0.0.0.0:11010 或纯端口 11010。');
	o.depends('mode', 'uci');
	o.placeholder = 'tcp://0.0.0.0:11010';
	o.optional = true;
	o.validate = validateList(
		function(v) { return isPort(v) || /^(tcp|udp|ws|wss|wg|quic):\/\/\S+$/.test(v); },
		'监听地址须为 1–65535 端口或以 tcp://、udp://、ws://、wss://、wg://、quic:// 开头。'
	);

	o = addOption('advanced', form.ListValue, 'default_protocol', api.labels.default_protocol, '节点间优先使用的传输协议，留空由内核自动选择。');
	o.depends('mode', 'uci');
	o.value('', '自动选择');
	o.value('tcp', 'TCP');
	o.value('udp', 'UDP');
	o.value('ws', 'WebSocket (WS)');
	o.value('wss', '加密 WebSocket (WSS)');
	o.value('wg', 'WireGuard (WG)');
	o.value('quic', 'QUIC');
	o.optional = true;

	o = addOption('advanced', form.ListValue, 'compression', api.labels.compression, '虚拟隧道数据包压缩算法，留空使用内核默认策略。');
	o.depends('mode', 'uci');
	o.value('', '使用默认设置');
	o.value('None', '不压缩（None）');
	o.value('Zstd', 'Zstd');
	o.value('Lzo', 'Lzo');
	o.optional = true;

	o = addOption('advanced', form.Value, 'mtu', api.labels.mtu, '虚拟网卡最大传输单元，留空自动协商，允许范围 1280–1500。');
	o.depends('mode', 'uci');
	o.datatype = 'and(uinteger,range(1280,1500))';
	o.placeholder = '自动（1280–1500）';
	o.optional = true;

	o = addOption('advanced', form.Value, 'socks5', api.labels.socks5, '在本机开启 SOCKS5 代理监听的端口号（1–65535），留空不启用。');
	o.depends('mode', 'uci');
	o.datatype = 'port';
	o.placeholder = '留空不启用';
	o.optional = true;

	o = addOption('advanced', form.DynamicList, 'port_forward', api.labels.port_forward, '格式为 协议://监听地址:端口/目标地址:端口，例如 tcp://0.0.0.0:8080/10.144.144.2:80。');
	o.depends('mode', 'uci');
	o.placeholder = 'tcp://0.0.0.0:8080/10.144.144.2:80';
	o.optional = true;
	o.validate = validateList(
		function(v) { return /^(tcp|udp):\/\/[^/\s]+\/[^/\s]+$/.test(v); },
		'端口转发规则格式应为 tcp://监听地址:端口/目标地址:端口 或 udp://...'
	);

	o = addOption('advanced', form.DynamicList, 'exit_node', api.labels.exit_node, '指定作为默认流量出口的远端节点虚拟 IPv4 地址。');
	o.depends('mode', 'uci');
	o.datatype = 'ip4addr("nomask")';
	o.placeholder = '例如 10.144.144.1';
	o.optional = true;

	o = addOption('advanced', form.DynamicList, 'manual_route', api.labels.manual_route, '手工指定经由虚拟网络转发的目标 IPv4 网段（CIDR）。');
	o.depends('mode', 'uci');
	o.datatype = 'cidr4';
	o.placeholder = '例如 192.168.20.0/24';
	o.optional = true;

	o = addOption('advanced', form.DynamicList, 'relay_network_whitelist', api.labels.relay_network_whitelist, '允许借用本机进行流量中继的网络名称或通配符（如 office-*）。');
	o.depends('mode', 'uci');
	o.placeholder = '例如 office-*';
	o.optional = true;
	o.validate = validateList(
		function(v) { return /^[A-Za-z0-9._*-]{1,64}$/.test(v); },
		'白名单项仅支持 1–64 位字母、数字、点、下划线、短横线或星号。'
	);

	o = addOption('advanced', form.Value, 'rpc_portal', api.labels.rpc_portal, '仅绑定本机 127.0.0.1（默认 15888），供 LuCI 查询节点与路由信息，须与内核配置一致。');
	o.datatype = 'port';
	o.placeholder = '15888';
	o.default = '15888';
	o.rmempty = false;

	// 全部 12 项 EasyTier 特性开关（均仅在 UCI 模式下显示）。
	FEATURE_FLAGS.forEach(function(item) {
		var flag = addOption('advanced', form.Flag, item.key, api.labels[item.key], item.desc);
		flag.depends('mode', 'uci');
		flag.rmempty = false;
		flag.default = item.defaultVal || '0';
	});

	// ==================== 4. 节点与路由 ====================
	mountLivePanel(s, 'topology', '_topology_panel', panels.topology.el);

	// ==================== 5. 接口与日志 ====================
	mountLivePanel(s, 'diagnostics', '_diagnostics_panel', panels.diagnostics.el);

	// 同步密码框占位符并在提交后清空明文输入。
	function refreshSecretUI(clearInput) {
		var placeholder = state.hasSecret ? '已设置，留空保持原密钥不变' : '请输入网络密钥';
		secretOpt.placeholder = placeholder;
		if (clearInput)
			mapData.main.network_secret = '';
		var widget = secretOpt.getUIElement('main');
		if (!widget) return;
		if (clearInput && typeof widget.setValue === 'function')
			widget.setValue('');
		var node = widget.node;
		var input = node && (node.tagName === 'INPUT' ? node : node.querySelector('input'));
		if (input)
			input.placeholder = placeholder;
	}

	// 校验或后端报错时自动切换到出错字段所在的标签页并聚焦输入框。
	function focusField(mapNode, field) {
		var tab = optionTabs[field];
		if (tab && mapNode) {
			var tabLink = mapNode.querySelector('.cbi-tabmenu > li[data-tab="' + tab + '"] > a');
			if (tabLink) tabLink.click();
		}
		var opt = optionMap[field];
		var widget = opt && opt.getUIElement('main');
		var node = widget && widget.node;
		var input = node && (node.tagName === 'INPUT' || node.tagName === 'SELECT' ? node : node.querySelector('input, select'));
		if (input) input.focus();
	}

	function clearTomlFeedback() {
		tomlFeedback.textContent = '';
	}

	return {
		map: m,
		data: mapData,
		refreshSecretUI: refreshSecretUI,
		focusField: focusField,
		clearTomlFeedback: clearTomlFeedback,
		bindConfigFileInput: function() {
			var widget = configFileOpt.getUIElement('main');
			var node = widget && widget.node;
			var input = node && (node.tagName === 'INPUT' ? node : node.querySelector('input'));
			if (input)
				input.addEventListener('input', clearTomlFeedback);
		}
	};
}

return baseclass.extend({
	configToModel: configToModel,
	syncModel: syncModel,
	buildPayload: buildPayload,
	buildMap: buildMap
});
