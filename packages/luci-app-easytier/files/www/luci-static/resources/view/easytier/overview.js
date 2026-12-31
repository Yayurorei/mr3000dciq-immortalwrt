'use strict';
'require view';
'require ui';
'require poll';
'require easytier.api as api';
'require easytier.components as C';

var flags = [ 'latency_first', 'multi_thread', 'use_smoltcp', 'proxy_forward_by_system',
	'enable_exit_node', 'enable_kcp_proxy', 'disable_kcp_input', 'disable_relay_kcp',
	'no_tun', 'disable_p2p', 'disable_ipv6', 'disable_encryption' ];
var access = {
	et_to_lan: '允许其他 EasyTier 节点访问本机代理的局域网设备。',
	lan_to_et: '允许局域网设备经本机访问 EasyTier 节点和远端子网。',
	et_to_wan: '允许组网设备经本机上网。用作出口时，还需启用出口节点功能。',
	masq: '对发往 EasyTier 网卡的流量改写源地址，便于远端设备回包。'
};
var modes = { uci: '常规配置', toml: '自定义 TOML 文件', server: '远程配置服务器' };

function modeOf(config) {
	return config.mode === 'toml' || config.mode === 'server' ? config.mode : 'uci';
}

function on(value) {
	return value === '1' || value === 1 || value === true;
}

function notify(message, error) {
	ui.addNotification(null, E('p', {}, [ C.text(message) ]), error ? 'danger' : 'info');
}

function heading(title) {
	return E('h3', {}, [ C.text(title) ]);
}

function hint(message) {
	return E('small', { 'class': 'et-muted' }, [ C.text(message) ]);
}

function bar(children) {
	return E('div', { 'class': 'et-bar' }, children);
}

function panel(children, style) {
	return E('section', { 'class': 'cbi-section et-panel ' + (style || '') }, children);
}

function grid(children) {
	return E('div', { 'class': 'et-grid' }, children);
}

function editor(config, save) {
	var fields = Object.create(null), lists = Object.create(null);
	var mode = modeOf(config), hasSecret = on(config.network_secret_set);
	var subnets = [];

	function wrap(key, input, note) {
		fields[key] = input;
		var children = [ E('label', { 'for': input.id }, [ C.text(api.labels[key]) ]), input ];
		if (note) children.push(hint(note));
		return E('div', { 'class': 'et-field' }, children);
	}

	function field(key, placeholder, note, attrs) {
		var input = E('input', Object.assign({
			'type': 'text', 'id': 'et-' + key, 'autocomplete': 'off', 'spellcheck': 'false',
			'placeholder': placeholder || ''
		}, attrs));
		if (key !== 'network_secret') input.value = config[key] || '';
		return wrap(key, input, note);
	}

	function select(key, choices) {
		var input = E('select', { 'id': 'et-' + key }, choices.map(function(choice) {
			return E('option', { 'value': choice[0] }, [ C.text(choice[1]) ]);
		}));
		input.value = config[key] || '';
		return wrap(key, input);
	}

	function list(key, placeholder, note, shortcut) {
		var label = api.labels[key];
		var control = C.list(label, config[key], placeholder, shortcut);
		lists[key] = control;
		var children = [ E('span', {}, [ C.text(label) ]), control.el ];
		if (note) children.push(hint(note));
		return E('div', { 'class': 'et-field et-wide' }, children);
	}

	function toggle(key, note) {
		var checked = config[key] == null ? key === 'multi_thread' : on(config[key]);
		var control = C.toggle(api.labels[key], checked, note);
		fields[key] = control.input;
		return control.el;
	}

	function resetSecret() {
		fields.network_secret.value = '';
		fields.network_secret.placeholder = hasSecret ? '已设置，留空保持不变' : '请输入网络密钥';
	}

	var general = grid([
		field('network_name', '同一网络的节点使用相同名称'),
		field('network_secret', '', '留空保留已保存的密钥。', { 'type': 'password', 'autocomplete': 'new-password' }),
		field('ipv4', '留空通过 DHCP 自动获取'),
		field('ipv6', '例如 fd00::2'),
		list('peer', C.publicPeer, '公共节点地址仅作示例，请根据需要修改。', {
			label: '添加公共节点模板', values: function() { return [ C.publicPeer ]; }
		}),
		field('external_node', '例如 ' + C.publicPeer, '可选，用于发现同一网络中的其他节点。')
	]);
	resetSecret();

	var checkResult = E('span', { 'role': 'status', 'class': 'et-feedback' });
	var checkButton = C.button('校验 TOML 语法', function() {
		var path = fields.config_file.value.trim();
		if (!path) {
			checkResult.textContent = '请先填写 TOML 文件路径。';
			fields.config_file.focus();
			return;
		}
		checkButton.disabled = true;
		checkResult.className = 'et-feedback';
		checkResult.textContent = '正在校验…';
		function show(ok, message) {
			if (fields.config_file.value.trim() !== path) return;
			checkResult.className = 'et-feedback ' + (ok ? 'et-good' : 'et-warn');
			checkResult.textContent = message || (ok ? '校验通过。' : '校验失败。');
		}
		return api.check_toml(path).then(function(result) {
			show(result.ok, result.message);
		}, function(err) {
			show(false, err.message);
		}).finally(function() { checkButton.disabled = false; });
	});
	var custom = E('div', { 'class': 'et-stack' }, [
		field('config_file', '/etc/easytier/config.toml', '请选择 /etc/easytier/ 目录下的普通 .toml 文件，不支持符号链接。'),
		E('div', { 'class': 'et-actions' }, [ checkButton, checkResult ])
	]);
	fields.config_file.addEventListener('input', function() { checkResult.textContent = ''; });

	var server = grid([
		field('config_server', '例如 tcp://example.org:22020/令牌', '连接 easytier-web，支持 tcp://、udp://、ws:// 和 wss://。'),
		field('machine_id', '用于识别本机的唯一标识')
	]);

	var proxy = list('proxy_network', '192.168.1.0/24 或 192.168.1.0/24->10.10.1.0/24',
		'每行填写一个网段（CIDR）。网段冲突时，可按“源网段->目标网段”映射。', {
			label: '填入本机局域网网段',
			values: function() {
				if (!subnets.length) notify('未检测到本机局域网网段，请手动填写。', true);
				return subnets;
			}
		});
	var accessNote = hint('');
	var accessPanel = panel([
		heading('子网代理与访问控制'), proxy, accessNote,
		E('div', { 'class': 'et-grid et-access' }, Object.keys(access).map(function(key) {
			return toggle('ac_' + key, access[key]);
		}))
	], 'et-policy');

	// 三种模式移动同一组输入框，切换时保留网卡名、管理端口和各模式的草稿。
	var device = field('dev_name', 'easytier0', '用于防火墙和接口监测，须与实际虚拟网卡名一致。');
	fields.dev_name.value = config.dev_name || 'easytier0';
	var portal = field('rpc_portal', '15888', '仅连接本机 127.0.0.1，须与 EasyTier 的 RPC 端口一致。', { 'inputmode': 'numeric' });
	fields.rpc_portal.value = String(config.rpc_portal || '127.0.0.1:15888').replace(/^127\.0\.0\.1:/, '');
	var external = grid([]);
	var hostname = field('hostname', '留空使用系统主机名');
	var advanced = grid([
		hostname,
		list('listener', 'tcp://0.0.0.0:11010'),
		select('default_protocol', [ [ '', '自动选择' ], [ 'tcp', 'TCP' ], [ 'udp', 'UDP' ],
			[ 'ws', 'WebSocket' ], [ 'wss', '加密 WebSocket' ], [ 'wg', 'WireGuard' ], [ 'quic', 'QUIC' ] ]),
		select('compression', [ [ '', '使用默认设置' ], [ 'None', '无' ], [ 'Zstd', 'Zstd' ], [ 'Lzo', 'Lzo' ] ]),
		field('mtu', '自动（1280–1500）', '', { 'type': 'number', 'min': '1280', 'max': '1500', 'step': '1' }),
		field('socks5', '留空不启用', '', { 'inputmode': 'numeric' }),
		list('port_forward', 'tcp://0.0.0.0:8080/10.0.0.2:80', '每行一条规则，填写协议、监听地址和目标地址。'),
		list('exit_node', '出口节点的虚拟 IP'),
		list('manual_route', '例如 192.168.20.0/24'),
		list('relay_network_whitelist', '允许使用本机中继的网络名称'),
		E('div', { 'class': 'et-options et-wide' }, flags.map(function(key) { return toggle(key); }))
	]);
	var details = E('details', { 'class': 'cbi-section et-panel' }, [
		E('summary', {}, [ C.text('高级网络与性能') ]), advanced
	]);
	var buttons = {};
	var switcher = E('div', { 'class': 'et-modes', 'role': 'group', 'aria-label': '配置方式' },
		Object.keys(modes).map(function(key) {
			buttons[key] = C.button(modes[key], function() { switchMode(key); });
			return buttons[key];
		}));

	function switchMode(next) {
		mode = next;
		Object.keys(buttons).forEach(function(key) {
			buttons[key].setAttribute('aria-pressed', String(key === mode));
		});
		var uci = mode === 'uci';
		general.hidden = proxy.hidden = details.hidden = !uci;
		custom.hidden = mode !== 'toml';
		server.hidden = mode !== 'server';
		external.hidden = uci;
		accessNote.textContent = (uci ? '' : '子网代理由' + (mode === 'toml' ? ' TOML 文件' : '远程服务器') + '配置。') +
			'以下开关控制本机 OpenWrt 防火墙，仅放行所需的流量。';
		if (uci) {
			advanced.insertBefore(device, hostname.nextSibling);
			advanced.insertBefore(portal, fields.socks5.parentNode.nextSibling);
		}
		else {
			external.appendChild(device);
			external.appendChild(portal);
		}
	}
	switchMode(mode);

	function focus(key) {
		var input = fields[key] || (lists[key] && lists[key].el.querySelector('input'));
		if (!input) return;
		if (details.contains(input)) details.open = true;
		input.focus();
	}

	function invalid(key, message) {
		focus(key);
		notify(message, true);
		return null;
	}

	function value(key) { return fields[key].value.trim(); }
	function port(number) { return /^[1-9]\d{0,4}$/.test(number) && +number <= 65535; }

	// 按模式明确挑选字段，避免把隐藏的输入或空列表写回其他配置。
	function read(enabled) {
		if (!port(value('rpc_portal'))) return invalid('rpc_portal', '本地 RPC 端口应为 1–65535 之间的整数。');
		var data = {
			mode: mode, enabled: enabled ? '1' : '0', dev_name: value('dev_name') || 'easytier0',
			rpc_portal: '127.0.0.1:' + value('rpc_portal')
		};
		Object.keys(access).forEach(function(key) {
			data['ac_' + key] = fields['ac_' + key].checked ? '1' : '0';
		});
		if (mode === 'toml') {
			data.config_file = value('config_file');
			if (!data.config_file) return invalid('config_file', '请填写 TOML 文件路径。');
			return data;
		}
		if (mode === 'server') {
			data.config_server = value('config_server');
			data.machine_id = value('machine_id');
			if (!/^(tcp|udp|ws|wss):\/\/\S+$/.test(data.config_server))
				return invalid('config_server', '请填写以 tcp://、udp://、ws:// 或 wss:// 开头的服务器地址。');
			return data;
		}
		if (!fields.mtu.validity.valid || (value('mtu') && !/^\d{4}$/.test(value('mtu'))))
			return invalid('mtu', 'MTU 请留空或填写 1280–1500 之间的整数。');
		if (value('socks5') && !port(value('socks5')))
			return invalid('socks5', 'SOCKS5 端口请留空或填写 1–65535 之间的整数。');
		data.network_name = fields.network_name.value;
		data.network_secret = fields.network_secret.value;
		data.keep_secret = hasSecret && data.network_secret === '';
		[ 'ipv4', 'ipv6', 'external_node', 'hostname', 'default_protocol', 'compression', 'mtu', 'socks5' ].forEach(function(key) {
			data[key] = value(key);
		});
		Object.keys(lists).forEach(function(key) { data[key] = lists[key].read(); });
		flags.forEach(function(key) { data[key] = fields[key].checked ? '1' : '0'; });
		return data;
	}

	return {
		panel: E('fieldset', { 'class': 'et-editor et-stack' }, [
			panel([ bar([ heading('组网配置'), switcher ]), general, custom, server, external ]),
			accessPanel, details,
			E('div', { 'class': 'et-save' }, [ C.button('保存并应用', save, 'cbi-button-apply et-primary') ])
		]),
		read: read,
		focus: focus,
		updateSubnets: function(values) {
			subnets = Array.isArray(values) ? values.filter(function(s) { return typeof s === 'string' && s.trim(); }) : [];
		},
		committed: function(data) {
			if (data.mode !== 'uci') return;
			hasSecret = !!data.network_secret || data.keep_secret;
			resetSecret();
		}
	};
}

function dashboard() {
	var stateBox = E('div', { 'class': 'et-title' });
	var stats = E('div', { 'class': 'et-stats' });
	var peersBox = E('div', { 'class': 'et-scroll' });
	var routesBox = E('div', { 'class': 'et-scroll' });
	var freshness = E('span', { 'class': 'et-muted' });
	var interfaceStats = E('div', { 'class': 'et-stats' });
	var checks = E('ul', { 'class': 'et-checks' });
	var meter = C.trafficMeter();

	function check(label, value, tone) {
		return E('li', {}, [ C.text(label), C.badge(value, tone) ]);
	}

	function update(data) {
		// CLI 会将本机列入对等节点，在线数只统计远端。
		var all = Array.isArray(data.peers) ? data.peers.filter(Boolean) : [];
		var local = all.find(function(p) { return /^local$/i.test(p.cost); }) || {};
		var peers = all.filter(function(p) { return !/^local$/i.test(p.cost); });
		var node = data.node || {}, iface = data.iface || {}, ac = data.access_control || {};
		var name = iface.name || data.config.dev_name || 'easytier0';
		var address = iface.ipv4 || node.ipv4_addr || node.ipv4 || local.ipv4;
		var state = !data.installed ? '未安装' : data.running ? '运行中' : '已停止';
		var link = !iface.present ? '未检测到' : iface.up ? '已连接' : '未启用';
		var hnat = data.hnat_bypass ? '已启用' : '未检测到';
		var lan = ac.zone_active && ac.et_to_lan;
		var version = data.version || node.version;
		stateBox.replaceChildren(
			E('h2', {}, [ C.text('EasyTier') ]),
			C.badge(state, data.running ? 'good' : 'neutral'),
			hint(modes[modeOf(data.config)] + (version ? ' · ' + version : ''))
		);
		stats.replaceChildren(
			C.kpi('运行状态', state, name + ' · ' + link),
			C.kpi('本机虚拟 IP', address, node.hostname || local.hostname || data.config.hostname),
			C.kpi('在线对等节点', peers.length, '直连 ' + peers.filter(C.direct).length + ' · 中继 ' + peers.filter(C.relayed).length),
			C.kpi('HNAT 旁路', hnat, lan ? '局域网子网已放行' : '局域网子网未放行')
		);
		peersBox.replaceChildren(C.peersTable(peers));
		routesBox.replaceChildren(C.routesTable(Array.isArray(data.routes) ? data.routes : []));
		var traffic = meter(iface);
		interfaceStats.replaceChildren(
			C.kpi('虚拟网卡', name, link),
			C.kpi('接口 IPv4 地址', iface.ipv4, 'MTU ' + (iface.mtu || '—')),
			traffic[0], traffic[1]
		);
		checks.replaceChildren(
			check('HNAT 旁路表', data.hnat_bypass ? '已检测到' : '未检测到', data.hnat_bypass ? 'good' : 'warn'),
			check('EasyTier 防火墙区域', ac.zone_active ? '已生效' : '未生效', ac.zone_active ? 'good' : 'warn')
		);
		Object.keys(access).forEach(function(key) {
			var status = !ac[key] ? '已关闭' : !ac.zone_active ? '未生效' : key === 'masq' ? '已启用' : '已放行';
			checks.appendChild(check(api.labels['ac_' + key], status, !ac[key] ? 'neutral' : ac.zone_active ? 'good' : 'warn'));
		});
		freshness.textContent = '更新于 ' + new Date().toLocaleTimeString();
	}

	return {
		update: update, state: stateBox, freshness: freshness,
		stale: function() { freshness.textContent = '更新失败，显示上次数据'; },
		overview: E('div', { 'class': 'et-stack' }, [
			stats, panel([ heading('在线对等节点'), peersBox ]),
			panel([ heading('虚拟路由与子网代理'), routesBox ])
		]),
		diagnostics: E('div', { 'class': 'et-stack' }, [
			interfaceStats, panel([ heading('HNAT 旁路与防火墙检查'), checks ])
		])
	};
}

function logViewer() {
	var output = E('pre', { 'class': 'et-log', 'tabindex': '0', 'aria-label': '运行日志' });
	var feedback = E('span', { 'class': 'et-muted', 'role': 'status' });
	var reload = C.button('刷新日志', refresh);
	var active = false, sequence = 0, follow = true;

	function refresh() {
		if (!active || reload.disabled) return Promise.resolve();
		var request = ++sequence;
		reload.disabled = true;
		feedback.textContent = '正在读取…';
		return api.logs().then(function(lines) {
			if (request !== sequence) return;
			// 查阅旧日志时保留滚动位置，停留在末尾时才跟随新日志。
			var content = lines.join('\n') || '暂无运行日志';
			if (output.textContent !== content) {
				var top = output.scrollTop;
				output.textContent = content;
				output.scrollTop = follow ? output.scrollHeight : top;
			}
			feedback.textContent = '更新于 ' + new Date().toLocaleTimeString();
		}, function(err) {
			if (request === sequence) feedback.textContent = err.message;
		}).finally(function() {
			if (request === sequence) reload.disabled = false;
		});
	}
	output.addEventListener('scroll', function() {
		follow = output.scrollHeight - output.scrollTop - output.clientHeight < 16;
	});

	return {
		panel: panel([
			bar([ heading('运行日志'), E('div', { 'class': 'et-actions' }, [ feedback, reload ]) ]),
			output
		]),
		setActive: function(visible) {
			if (visible === active) return;
			active = visible;
			if (visible) {
				refresh();
				poll.add(refresh, 3);
			}
			else {
				sequence++;
				poll.remove(refresh);
				reload.disabled = false;
			}
		}
	};
}

// 顶部开关只操作已保存的模式，不读取或清空编辑中的草稿。
function enablePayload(config, enabled) {
	var data = { mode: modeOf(config), enabled: enabled ? '1' : '0' };
	if (data.mode === 'toml') data.config_file = config.config_file || '';
	else if (data.mode === 'server') {
		data.config_server = config.config_server || '';
		data.machine_id = config.machine_id || '';
	}
	else {
		data.network_name = config.network_name || '';
		data.network_secret = '';
		data.keep_secret = on(config.network_secret_set);
	}
	return data;
}

return view.extend({
	load: function() {
		return api.status();
	},

	render: function(data) {
		if (!document.getElementById('et-style'))
			document.head.appendChild(E('link', { 'id': 'et-style', 'rel': 'stylesheet', 'href': L.resource('easytier/style.css') }));

		var saved = data.config, readonly = L.hasViewPermission() === false;
		var live = dashboard(), logs = logViewer();
		var enable = C.toggle('启用', on(saved.enabled));
		var form = editor(saved, function() { return run('save'); });
		var busy = false, sequence = 0;
		var commands = { start: '启动', stop: '停止', restart: '重启' };
		var buttons = Object.keys(commands).map(function(name) {
			return C.button(commands[name], function() { return run(name); });
		});
		var toolbar = E('div', { 'class': 'et-actions' }, [ enable.el ].concat(readonly ? [ C.badge('只读') ] : buttons));
		enable.input.addEventListener('change', function() { run('enable'); });

		live.diagnostics.appendChild(logs.panel);
		var pages = [ live.overview, form.panel, live.diagnostics ];
		var tabs = [ '总览与拓扑', '组网与代理设置', '接口与日志' ].map(function(label, index) {
			var tab = C.button(label, function() { selectPage(index); });
			pages[index].id = 'et-page-' + index;
			tab.setAttribute('aria-controls', pages[index].id);
			return tab;
		});
		function selectPage(index) {
			pages.forEach(function(page, i) {
				page.hidden = i !== index;
				tabs[i].setAttribute('aria-pressed', String(i === index));
			});
			logs.setActive(index === 2);
		}
		var root = E('div', { 'class': 'et-app et-stack' }, [
			bar([ live.state, toolbar ]),
			bar([ E('nav', { 'class': 'et-tabs', 'aria-label': 'EasyTier 功能' }, tabs), live.freshness ])
		].concat(pages));

		function update(next) {
			saved = next.config;
			enable.input.checked = on(saved.enabled);
			form.updateSubnets(next.local_subnets);
			live.update(next);
		}

		// 操作前发出的状态请求不能覆盖操作结果；切离 LuCI 页面时注销轮询。
		function refresh() {
			if (!root.isConnected) {
				poll.remove(refresh);
				logs.setActive(false);
				return Promise.resolve();
			}
			if (busy) return Promise.resolve();
			var request = ++sequence;
			return api.status().then(function(next) {
				if (request === sequence) update(next);
			}, function() {
				if (request === sequence) live.stale();
			});
		}

		function lock(active) {
			busy = active;
			buttons.forEach(function(button) { button.disabled = readonly || active; });
			form.panel.disabled = enable.input.disabled = readonly || active;
		}

		function run(name) {
			if (readonly || busy) return;
			var saving = name === 'save', enabling = name === 'enable';
			var payload = saving ? form.read(enable.input.checked) : enabling ? enablePayload(saved, enable.input.checked) : null;
			if (saving && !payload) return;
			sequence++;
			lock(true);
			function committed() {
				if (!payload) return;
				saved.enabled = payload.enabled;
				if (saving) {
					form.committed(payload);
					saved.mode = payload.mode;
					if (payload.mode === 'uci') {
						saved.network_name = payload.network_name;
						saved.network_secret_set = !!payload.network_secret || payload.keep_secret;
					}
					else if (payload.mode === 'toml') saved.config_file = payload.config_file;
					else {
						saved.config_server = payload.config_server;
						saved.machine_id = payload.machine_id;
					}
				}
			}
			return (payload ? api.save(payload) : api.action(name)).then(function() {
				committed();
				if (saving) notify('配置已保存并应用。');
				else if (enabling) notify(on(payload.enabled) ? '已启用 EasyTier。' : '已停用 EasyTier。');
				else notify('已执行' + commands[name] + '操作。');
			}, function(err) {
				if (err.committed) committed();
				enable.input.checked = on(saved.enabled);
				lock(false);
				if (err.field && payload) {
					selectPage(1);
					form.focus(err.field);
				}
				notify(err.message, true);
			}).finally(function() {
				lock(false);
				return refresh();
			});
		}

		update(data);
		lock(false);
		selectPage(0);
		poll.add(refresh, 5);
		return root;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
