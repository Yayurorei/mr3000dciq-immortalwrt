'use strict';
'require view';
'require poll';
'require tailscale.api as api';
'require tailscale.components as C';

const backendLabels = {
	Running: '已连接', Stopped: '已断开', Starting: '连接中',
	Unavailable: '服务不可用',
	NeedsLogin: '需要登录', NeedsMachineAuth: '等待设备批准',
	NoState: '尚未就绪', InUseOtherUser: '其他用户正在使用'
};

function stateText(s) {
	if (!s.installed) return '未安装';
	if (!s.running) return '服务已停止';
	return backendLabels[s.backend_state] || s.backend_state || '等待连接';
}

function metrics(s, peers) {
	const local = s.self || {};
	const ips = C.addresses(local);
	const online = peers.filter(peer => peer.online).length + (local.online ? 1 : 0);
	const total = peers.length + (s.self ? 1 : 0);
	return [
		C.kpi('服务与连接', s.running ? '运行中' : (s.installed ? '已停止' : '未安装'),
			stateText(s) + ' · ' + (s.enabled ? '开机自启' : '手动启动')),
		C.kpi('本机 Tailscale IP', ips[0] || '—', C.hostname(local)),
		C.kpi('在线节点', online + ' / ' + total, s.self ? '含本机' : '远端节点'),
		C.kpi('HNAT 旁路表', s.hnat_bypass ? '已存在' : '未检测到', 'Tailscale ' + (s.version || '—'))
	];
}

function settings(network, daemon, connect, save) {
	const net = (key, title, opts) => C.field(network, key, title, opts);
	const service = (key, title, opts) => C.field(daemon, key, title, opts);
	const toggle = { type: 'checkbox' };
	const common = E('div', { 'class': 'ts-grid' }, [
		net('advertise_routes', '通告路由', {
			placeholder: '192.168.1.0/24', note: '多个 CIDR 网段用英文逗号分隔，通告后需在控制台批准。'
		}),
		net('auth_key', '一次性预认证密钥', {
			type: 'password', placeholder: '可选，留空使用浏览器登录', note: '仅用于本次连接，提交后立即清空。'
		})
	]);
	const switches = E('div', { 'class': 'ts-switches' }, [
		net('accept_routes', '接收路由', toggle),
		net('advertise_exit_node', '通告出口节点', toggle),
		net('accept_dns', '接受 MagicDNS', toggle)
	]);
	const advanced = E('details', { 'class': 'ts-advanced' }, [
		C.label('summary', '高级设置'),
		E('div', { 'class': 'ts-grid' }, [
			net('hostname', '自定义主机名', { placeholder: '默认使用系统主机名' }),
			net('login_server', 'Headscale 控制服务器 URL', { type: 'url', placeholder: '留空使用 Tailscale 官方服务' }),
			net('exit_node', '使用出口节点', { placeholder: '节点名称或 Tailscale IP，留空停用' }),
			net('exit_node_allow_lan_access', '使用出口节点时允许访问局域网', toggle),
			net('reset', '连接时重置未指定的组网参数', toggle)
		]),
		C.label('h4', '守护进程'),
		E('div', { 'class': 'ts-grid' }, [
			service('port', '守护端口', { type: 'number' }),
			service('fw_mode', '防火墙模式', { choices: [ [ 'nftables', 'nftables' ], [ 'iptables', 'iptables' ] ] }),
			service('state_file', '状态文件', { placeholder: '/etc/tailscale/tailscaled.state' }),
			service('autostart', '开机自启', toggle)
		]),
		E('div', { 'class': 'ts-switches' }, [
			service('log_stdout', '记录标准输出', toggle),
			service('log_stderr', '记录错误输出', toggle)
		]),
		E('div', { 'class': 'ts-row ts-footer' }, [
			C.label('span', '守护进程设置单独保存。', 'ts-note'),
			C.button('保存守护进程设置', save, 'ts-action')
		])
	]);
	return E('section', { 'class': 'ts-panel' }, [
		C.label('h3', '组网参数'), common, switches, advanced,
		E('div', { 'class': 'ts-row ts-footer' }, [
			C.label('span', '连接时应用以上组网参数。', 'ts-note'),
			C.button('应用并连接', connect, 'ts-primary ts-action')
		])
	]);
}

// 每个字段独立跟踪编辑，首次启动后仍能读到守护进程返回的真实配置。
function bindFields(fields) {
	const edited = new Set();
	for (const [key, input] of Object.entries(fields)) {
		input.addEventListener('input', () => edited.add(key));
		input.addEventListener('change', () => edited.add(key));
	}
	return function(prefs) {
		for (const [key, input] of Object.entries(fields)) {
			if (key === 'auth_key' || key === 'reset' || edited.has(key) || document.activeElement === input) continue;
			const value = prefs[key];
			if (value == null) continue;
			if (input.type === 'checkbox') input.checked = !!value;
			else if (input.value !== String(value)) {
				if (input.tagName === 'SELECT' && !Array.from(input.options).some(opt => opt.value === value))
					input.add(new Option(value, value));
				input.value = value;
			}
		}
	};
}

function readFields(fields) {
	const values = {};
	for (const [key, input] of Object.entries(fields)) {
		if (!input.checkValidity()) {
			const details = input.closest('details');
			if (details) details.open = true;
			input.reportValidity();
			return null;
		}
		if (input.type === 'checkbox') values[key] = input.checked;
		else if (input.type === 'number') values[key] = input.valueAsNumber;
		else values[key] = input.value.trim();
	}
	return values;
}

return view.extend({
	handleSave: null,
	handleSaveApply: null,
	handleReset: null,

	render: function() {
		if (!document.getElementById('ts-stylesheet')) {
			document.head.appendChild(E('link', {
				id: 'ts-stylesheet', rel: 'stylesheet', href: L.resource('tailscale/style.css')
			}));
		}

		const network = {}, daemon = {};
		const badge = E('span', { role: 'status' }, [ C.pill('读取中') ]);
		const feedback = E('div', { role: 'status' });
		const warning = E('div', { role: 'alert', 'class': 'ts-error' });
		const cards = E('div', { 'class': 'ts-cards' });
		const login = E('div');
		const nodes = E('div', { 'class': 'ts-nodes' });
		let state = null, busy = false, generation = 0;
		let lastLogin = null, pendingUrl = '', lastNodes = '';

		const start = C.button('启动', () => service('start', '启动'));
		const stop = C.button('停止', () => service('stop', '停止'));
		const restart = C.button('重启', () => service('restart', '重启'));
		const up = C.button('连接 (Up)', connect, 'ts-primary');
		const down = C.button('断开 (Down)', () => confirm('断开', () => api.down()));
		const logout = C.button('注销 (Logout)', () => confirm('注销', () => api.logout()), 'ts-danger');
		const panel = settings(network, daemon, connect, save);
		const readonly = L.hasViewPermission() === false;
		if (readonly)
			panel.querySelectorAll('input, select').forEach(input => { input.disabled = true; });
		const syncNetwork = bindFields(network);
		const syncDaemon = bindFields(daemon);
		const root = E('div', { 'class': 'ts-app' }, [
			E('div', { 'class': 'ts-row ts-header' }, [
				E('div', { 'class': 'ts-row' }, [ C.label('h2', 'Tailscale'), badge ]),
				E('div', { 'class': 'ts-row ts-toolbar' }, [ start, stop, restart, up, down, logout ])
			]),
			warning, feedback, cards, login, panel,
			E('section', { 'class': 'ts-panel' }, [ C.label('h3', '节点列表'), nodes ])
		]);

		function updateButtons() {
			const locked = readonly || busy || !state || !state.installed;
			const running = !!(state && state.running);
			start.disabled = locked || running;
			up.disabled = locked;
			stop.disabled = restart.disabled = logout.disabled = locked || !running;
			down.disabled = locked || !running || state.backend_state === 'Stopped';
			root.querySelectorAll('.ts-action').forEach(btn => { btn.disabled = locked; });
			root.setAttribute('aria-busy', String(busy));
		}

		// 同一链接保留原来的输入框，方便选中和复制。
		function showLogin(url) {
			if (url === lastLogin) return;
			lastLogin = url;
			if (url === null) login.replaceChildren();
			else login.replaceChildren(C.loginBanner(url, connect));
			updateButtons();
		}

		function paint(s) {
			state = s;
			const peers = Array.isArray(s.peers) ? s.peers : Object.values(s.peers || {});
			const self = s.self && (s.self.hostname || s.self.dns_name || C.addresses(s.self).length || s.self.online)
				? s.self : null;
			const tone = s.running && s.backend_state === 'Running' ? 'ts-ok' : 'ts-warn';
			const status = stateText(s);
			if (badge.textContent !== status) badge.replaceChildren(C.pill(status, tone));
			cards.replaceChildren(...metrics({ ...s, self }, peers));
			if (s.running && s.backend_state === 'NeedsLogin') {
				if (s.auth_url) pendingUrl = '';
				showLogin(s.auth_url || pendingUrl || '');
			} else if (!s.running || ![ 'Starting', 'Unavailable' ].includes(s.backend_state) || !pendingUrl) {
				pendingUrl = '';
				showLogin(null);
			}
			const snapshot = JSON.stringify([self, peers]);
			if (snapshot !== lastNodes) {
				nodes.replaceChildren(C.nodeTable(self, peers));
				lastNodes = snapshot;
			}
			syncNetwork(s.prefs || {});
			syncDaemon({ ...s.prefs, autostart: s.enabled });
			updateButtons();
		}

		// 操作开始前发出的轮询结果不得覆盖新状态。
		async function refresh() {
			const id = ++generation;
			try {
				const s = await api.status();
				if (id !== generation) return;
				paint(s);
				warning.textContent = '';
			} catch (err) {
				if (id !== generation) return;
				if (!state) badge.replaceChildren(C.pill('读取失败', 'ts-warn'));
				warning.textContent = '状态更新失败，稍后自动重试。' + (err.message || '');
			}
		}

		async function execute(title, action) {
			if (busy) return;
			busy = true;
			generation++;
			updateButtons();
			feedback.className = 'ts-note';
			feedback.textContent = '正在' + title + '…';
			try {
				const result = await action();
				pendingUrl = result.auth_url || '';
				const needsLogin = result.backend_state === 'NeedsLogin' || !!pendingUrl;
				showLogin(needsLogin ? pendingUrl : null);
				feedback.textContent = needsLogin ? '' : title + '请求已完成。';
			} catch (err) {
				feedback.className = 'ts-error';
				feedback.textContent = title + '失败。' + (err.message || '请稍后重试。');
			} finally {
				await refresh();
				busy = false;
				updateButtons();
			}
		}

		function confirm(title, action) {
			let message = '';
			if (title === '注销') message = '注销会移除本机登录凭据，之后需要重新授权。';
			if (title === '保存守护进程设置') message = '修改守护进程参数会重启运行中的服务。';
			C.confirmAction(title, message + '操作可能中断通过 Tailscale 建立的管理连接，确定继续吗？',
				() => execute(title, action));
		}

		function service(action, title) {
			const call = () => api.service(action);
			if (action === 'start') execute(title, call);
			else confirm(title, call);
		}

		function connect() {
			function submit() {
				if (busy) return;
				const values = readFields(network);
				if (!values) return;
				network.auth_key.value = '';
				network.reset.checked = false;
				execute('连接', () => api.up(values));
			}
			if (network.reset.checked)
				C.confirmAction('重置并连接', '未指定的组网参数将恢复默认值，可能影响当前连接。', submit);
			else submit();
		}

		function save() {
			const values = readFields(daemon);
			if (values) confirm('保存守护进程设置', () => api.saveDaemon(values));
		}

		// LuCI 可能在挂载前触发首次轮询。首次请求也走同一入口，避免并发读取。
		let mounted = false, reading = false, lastRead = 0;
		function tick() {
			if (root.isConnected) mounted = true;
			else if (mounted) return poll.remove(tick);
			if (busy || reading || Date.now() - lastRead < 4000) return;
			lastRead = Date.now();
			reading = true;
			return refresh().finally(() => { reading = false; });
		}
		updateButtons();
		poll.add(tick, 5);
		tick();
		return root;
	}
});
