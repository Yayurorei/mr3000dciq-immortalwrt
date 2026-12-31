'use strict';
'require view';
'require ui';
'require poll';
'require easytier.api as api';
'require easytier.components as C';

var flags = [ 'latency_first', 'use_smoltcp', 'no_tun', 'disable_p2p',
	'enable_exit_node', 'disable_ipv6', 'disable_encryption' ];

function notify(message, error) {
	ui.addNotification(null, E('p', {}, [ C.text(message) ]), error ? 'danger' : 'info');
}

function heading(title) {
	return E('h3', {}, [ C.text(title) ]);
}

function editor(config) {
	var fields = Object.create(null), lists = Object.create(null);
	var mode = config.mode === 'toml' ? 'toml' : 'uci';
	var hasSecret = !!config.network_secret_set;
	var enable = C.toggle('启用', config.enabled === '1');

	function field(key, attrs, hint) {
		var input = E('input', Object.assign({
			'type': 'text', 'id': 'et-' + key, 'autocomplete': 'off', 'spellcheck': 'false'
		}, attrs));
		if (key !== 'network_secret') input.value = config[key] || '';
		fields[key] = input;
		var children = [ E('label', { 'for': input.id }, [ C.text(api.labels[key]) ]), input ];
		if (hint) children.push(E('small', { 'class': 'et-muted' }, [ C.text(hint) ]));
		return E('div', { 'class': 'et-field' }, children);
	}

	function list(key, placeholder) {
		var label = api.labels[key];
		var control = C.list(label, config[key], placeholder, key === 'peer');
		lists[key] = control;
		return E('div', { 'class': 'et-field et-wide' }, [
			E('span', {}, [ C.text(label) ]), control.el
		]);
	}

	function resetSecret() {
		fields.network_secret.value = '';
		fields.network_secret.placeholder = hasSecret ? '已设置，留空保持不变' : '请输入网络密钥';
	}

	var portal = field('rpc_portal', {}, '仅允许本机访问，可修改端口。');
	fields.rpc_portal.value = config.rpc_portal || '127.0.0.1:15888';
	var advanced = E('div', { 'class': 'et-grid' }, [
		field('hostname', { 'placeholder': '留空使用系统主机名' }),
		field('dev_name', { 'placeholder': 'easytier0' }),
		list('listener', 'tcp://0.0.0.0:11010'),
		portal,
		field('mtu', { 'type': 'number', 'min': '1280', 'max': '1500', 'step': '1', 'placeholder': '自动（1280–1500）' }),
		E('div', { 'class': 'et-options et-wide' }, flags.map(function(key) {
			var toggle = C.toggle(api.labels[key], config[key] === '1');
			fields[key] = toggle.input;
			return toggle.el;
		}))
	]);
	fields.dev_name.value = config.dev_name || 'easytier0';

	var details = E('details', { 'class': 'et-wide' }, [
		E('summary', {}, '高级设置'), advanced
	]);
	var general = E('div', { 'class': 'et-grid' }, [
		field('network_name', { 'placeholder': '同一网络的节点使用相同名称' }),
		field('network_secret', { 'type': 'password', 'autocomplete': 'new-password' }),
		field('ipv4', { 'placeholder': '留空使用 DHCP' }),
		list('peer', 'tcp://public.easytier.top:11010'),
		list('proxy_network', '192.168.1.0/24 或 CIDR->CIDR'),
		details
	]);
	resetSecret();

	var custom = E('div', { 'class': 'et-grid' }, [
		field('config_file', { 'placeholder': '/etc/easytier/config.toml' }, '仅允许 /etc/easytier/ 目录下的常规 .toml 文件（不支持符号链接）。RPC 地址须与文件中的设置一致。')
	]);
	var normalButton = C.button('常规配置', function() { switchMode('uci'); });
	var customButton = C.button('自定义 TOML', function() { switchMode('toml'); });

	// 两种模式共用同一 RPC 输入框，切换时保留全部草稿。
	function switchMode(next) {
		mode = next;
		var toml = mode === 'toml';
		general.hidden = toml;
		custom.hidden = !toml;
		normalButton.setAttribute('aria-pressed', String(!toml));
		customButton.setAttribute('aria-pressed', String(toml));
		if (toml) custom.appendChild(portal);
		else advanced.insertBefore(portal, fields.mtu.parentNode);
	}
	switchMode(mode);

	function focus(key) {
		var input = fields[key] || (lists[key] && lists[key].el.querySelector('input'));
		if (!input) return;
		if (details.contains(input)) details.open = true;
		input.focus();
	}

	function read() {
		var address = fields.rpc_portal.value.trim();
		var match = /^127\.0\.0\.1:([1-9]\d{0,4})$/.exec(address);
		if (!match || +match[1] > 65535) {
			focus('rpc_portal');
			notify('RPC 地址须为 127.0.0.1:端口，端口范围为 1–65535。', true);
			return null;
		}
		var data = { mode: mode, enabled: enable.input.checked ? '1' : '0', rpc_portal: address };
		if (mode === 'toml') {
			data.config_file = fields.config_file.value.trim();
			return data;
		}
		if (!fields.mtu.validity.valid || (fields.mtu.value && !/^\d{4}$/.test(fields.mtu.value))) {
			focus('mtu');
			notify('MTU 请留空或填写 1280–1500 之间的整数。', true);
			return null;
		}
		data.network_name = fields.network_name.value;
		[ 'ipv4', 'hostname', 'dev_name', 'mtu' ].forEach(function(key) {
			data[key] = fields[key].value.trim();
		});
		data.network_secret = fields.network_secret.value;
		data.keep_secret = hasSecret && data.network_secret === '';
		Object.keys(lists).forEach(function(key) { data[key] = lists[key].read(); });
		flags.forEach(function(key) { data[key] = fields[key].checked ? '1' : '0'; });
		return data;
	}

	return {
		panel: E('fieldset', { 'class': 'et-panel et-editor' }, [
			E('div', { 'class': 'et-bar' }, [
				heading('组网配置'), E('div', { 'class': 'et-modes' }, [ normalButton, customButton ])
			]),
			general, custom
		]),
		enable: enable,
		read: read,
		focus: focus,
		committed: function(data) {
			if (data.mode !== 'uci') return;
			hasSecret = !!data.network_secret || data.keep_secret;
			resetSecret();
		}
	};
}

function dashboard() {
	var stats = E('div', { 'class': 'et-stats' });
	var peersBox = E('div', { 'class': 'et-scroll' });
	var routesBox = E('div', { 'class': 'et-scroll' });
	var freshness = E('span', { 'class': 'et-muted' });

	function update(data) {
		// CLI 将本机也列在 peer 表中，在线数仅统计远端。
		var all = Array.isArray(data.peers) ? data.peers.filter(Boolean) : [];
		var local = all.find(function(p) { return p.cost === 'Local'; }) || {};
		var node = data.node || {};
		var peers = all.filter(function(p) { return p.cost !== 'Local'; });
		var routes = Array.isArray(data.routes) ? data.routes : [];
		var running = data.running;
		var state = !data.installed ? '未安装' : running ? '运行中' : '已停止';
		var direct = peers.filter(C.direct).length;
		stats.replaceChildren(
			C.kpi('运行状态', C.badge(state, running ? 'good' : 'neutral'),
				data.config.enabled === '1' ? '已启用' : '未启用'),
			C.kpi('本机虚拟 IP', node.ipv4_addr || node.ipv4 || local.ipv4, node.hostname || local.hostname || data.config.hostname),
			C.kpi('在线对等节点', peers.length, 'P2P 直连 ' + direct),
			C.kpi('HNAT 旁路表', C.badge(data.hnat_bypass ? '已存在' : '未检测到', data.hnat_bypass ? 'good' : 'warn'),
				'EasyTier ' + (data.version || node.version || '—'))
		);
		peersBox.replaceChildren(C.peersTable(peers));
		routesBox.replaceChildren(C.routesTable(routes));
		freshness.textContent = '更新于 ' + new Date().toLocaleTimeString();
	}

	return {
		stats: stats, update: update,
		stale: function() { freshness.textContent = '更新失败，显示上次数据'; },
		panel: E('section', { 'class': 'et-panel' }, [
			E('div', { 'class': 'et-bar' }, [ heading('在线节点与路由'), freshness ]),
			peersBox, heading('子网代理路由'), routesBox
		])
	};
}

return view.extend({
	load: function() {
		return api.status();
	},

	render: function(data) {
		if (!document.getElementById('et-style'))
			document.head.appendChild(E('link', { 'id': 'et-style', 'rel': 'stylesheet', 'href': L.resource('easytier/style.css') }));

		var form = editor(data.config);
		var live = dashboard();
		var busy = false, sequence = 0;
		var commands = { start: '启动', stop: '停止', restart: '重启' };
		var buttons = Object.keys(commands).map(function(name) {
			return C.button(commands[name], function() { return run(name); });
		});
		buttons.push(C.button('保存并应用', function() { return run('save'); }, 'et-primary'));
		if (L.hasViewPermission() === false) {
			form.enable.input.disabled = form.panel.disabled = true;
			buttons = [ C.badge('只读') ];
		}

		// 丢弃操作前发出的旧请求，轮询只替换状态区，避免覆盖表单。
		function refresh() {
			if (busy) return Promise.resolve();
			var request = ++sequence;
			return api.status().then(function(next) {
				if (request === sequence) live.update(next);
			}, function() {
				if (request === sequence) live.stale();
			});
		}

		function lock(active, saving) {
			busy = active;
			buttons.forEach(function(button) { button.disabled = active; });
			form.panel.disabled = form.enable.input.disabled = active && saving;
		}

		function run(name) {
			if (busy) return;
			var saving = name === 'save';
			var payload = saving ? form.read() : null;
			if (saving && !payload) return;
			sequence++;
			lock(true, saving);
			return (saving ? api.save(payload) : api.action(name)).then(function() {
				if (saving) form.committed(payload);
				notify(saving ? '配置已保存并应用。' : '已执行' + commands[name] + '操作。');
			}, function(err) {
				if (err.committed) form.committed(payload);
				lock(false, saving);
				if (err.field) form.focus(err.field);
				notify(err.message, true);
			}).finally(function() {
				lock(false, saving);
				return refresh();
			});
		}

		live.update(data);
		poll.add(refresh, 5);
		return E('div', { 'class': 'et-app' }, [
			E('div', { 'class': 'et-bar et-header' }, [
				E('div', { 'class': 'et-title' }, [ E('h2', {}, 'EasyTier'), form.enable.el ]),
				E('div', { 'class': 'et-actions' }, buttons)
			]),
			live.stats, form.panel, live.panel
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
