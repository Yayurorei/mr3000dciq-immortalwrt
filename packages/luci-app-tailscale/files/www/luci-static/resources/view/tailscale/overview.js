'use strict';
'require view';
'require poll';
'require tailscale.api as api';
'require tailscale.components as C';
'require tailscale.settings as settings';
'require tailscale.diagnostics as diagnostics';

const backendLabels = {
	Running: '已连接', Stopped: '已断开', Starting: '连接中',
	Unavailable: '服务不可用',
	NeedsLogin: '需要登录', NeedsMachineAuth: '等待设备批准',
	NoState: '尚未就绪', InUseOtherUser: '其他用户正在使用'
};

function stateText(s) {
	if (!s.installed) return '未安装';
	if (!s.running) return '服务已停止';
	return backendLabels[s.backend_state] || '等待连接';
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
		C.kpi('硬件加速与多拨', s.hnat_bypass ? '已检测到 HNAT 旁路' : '未检测到 HNAT 旁路',
			C.campusStatus(s))
	];
}

// 切换时仅隐藏面板，保留未提交的设置、选中的登录链接和日志位置。
function tabs(panels, change) {
	const bar = E('div', { 'class': 'ts-tabs', role: 'tablist', 'aria-label': 'Tailscale 管理' });
	const buttons = panels.map(([title, panel], i) => {
		const button = C.button(title, () => select(i), 'ts-tab');
		button.id = 'ts-tab-' + i;
		button.setAttribute('role', 'tab');
		button.setAttribute('aria-controls', panel.id = 'ts-panel-' + i);
		panel.setAttribute('role', 'tabpanel');
		panel.setAttribute('aria-labelledby', button.id);
		bar.appendChild(button);
		return button;
	});
	function select(current) {
		buttons.forEach((button, i) => {
			button.setAttribute('aria-selected', String(i === current));
			button.tabIndex = i === current ? 0 : -1;
			panels[i][1].hidden = i !== current;
		});
		change(current);
	}
	bar.addEventListener('keydown', ev => {
		const i = buttons.indexOf(ev.target);
		const count = buttons.length;
		const next = { ArrowRight: (i + 1) % count, ArrowLeft: (i + count - 1) % count,
			Home: 0, End: count - 1 }[ev.key];
		if (next == null) return;
		ev.preventDefault();
		select(next);
		buttons[next].focus();
	});
	select(0);
	return { bar, select };
}

// 每个字段独立跟踪编辑，首次启动后仍能读到守护进程返回的真实配置。
function bindFields(fields) {
	const edited = new Set();
	for (const [key, input] of Object.entries(fields)) {
		input.addEventListener('input', () => edited.add(key));
		input.addEventListener('change', () => edited.add(key));
	}
	function sync(prefs) {
		for (const [key, input] of Object.entries(fields)) {
			if (key === 'auth_key' || key === 'reset' || edited.has(key) || document.activeElement === input) continue;
			const value = prefs[key];
			if (value == null) continue;
			if (input.type === 'checkbox') input.checked = !!value;
			else if (input.value !== String(value)) {
				if (input.tagName === 'SELECT' && !Array.from(input.options).some(opt => opt.value === value)) {
					input.selectedIndex = -1;
					continue;
				}
				input.value = value;
			}
		}
	}
	// 只清除已成功提交且未被继续编辑的字段。
	sync.saved = values => {
		for (const key of edited) {
			const input = fields[key];
			const value = input.type === 'checkbox' ? input.checked : input.value.trim();
			if (String(value) === String(values[key])) edited.delete(key);
		}
	};
	return sync;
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

		const network = {}, daemon = {}, access = {};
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
		const up = C.button('连接', reconnect, 'ts-primary');
		up.title = '使用已保存的组网设置连接';
		const down = C.button('断开', () => confirm('断开', () => api.down()));
		const logout = C.button('注销', () => confirm('注销', () => api.logout()), 'ts-danger');
		const config = settings.create(network, daemon, access, connect, save, saveAccess);
		const diag = diagnostics.create();
		const readonly = L.hasViewPermission() === false;
		const syncNetwork = bindFields(network);
		const syncDaemon = bindFields(daemon);
		const syncAccess = bindFields(access);
		const version = C.label('span', '', 'ts-note');
		const overview = E('div', { 'class': 'ts-stack' }, [
			E('div', { 'class': 'ts-row ts-toolbar' }, [ start, stop, restart, up, down, logout ]),
			cards, login,
			E('section', { 'class': 'ts-panel' }, [ C.label('h3', '节点列表'), nodes ])
		]);
		let logsVisible = false;
		const nav = tabs([
			[ '总览与节点', overview ], [ '子网与组网设置', config.element ], [ '接口与日志', diag.element ]
		], current => {
			logsVisible = current === 2;
			if (logsVisible) diag.refreshLogs();
		});
		const root = E('div', { 'class': 'ts-app' }, [
			E('div', { 'class': 'ts-row' }, [ C.label('h2', 'Tailscale'), badge, version ]),
			nav.bar, warning, feedback, overview, config.element, diag.element
		]);

		function updateButtons() {
			const locked = readonly || busy || !state || !state.installed;
			const running = !!(state && state.running);
			start.disabled = locked || running;
			up.disabled = locked;
			stop.disabled = restart.disabled = logout.disabled = locked || !running;
			down.disabled = locked || !running || state.backend_state === 'Stopped';
			config.element.querySelectorAll('input, select').forEach(input => {
				input.disabled = readonly || !state || !state.installed;
			});
			root.querySelectorAll('.ts-action').forEach(btn => { btn.disabled = locked; });
			root.setAttribute('aria-busy', String(busy));
		}

		// 同一链接保留原来的输入框，方便选中和复制。
		function showLogin(url) {
			if (url === lastLogin) return;
			lastLogin = url;
			if (url === null) login.replaceChildren();
			else login.replaceChildren(C.loginBanner(url, reconnect));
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
			version.textContent = s.version || '';
			const ac = s.access_control || {};
			syncAccess({ ac_ts_to_lan: ac.ts_to_lan, ac_lan_to_ts: ac.lan_to_ts,
				ac_ts_to_wan: ac.ts_to_wan, ac_masq: ac.masq });
			config.update(s);
			diag.update(s);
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
				feedback.textContent = title + '成功。';
				if (result.backend_state) {
					pendingUrl = result.auth_url || '';
					if (result.backend_state === 'NeedsLogin' || pendingUrl) {
						showLogin(pendingUrl);
						nav.select(0);
						feedback.textContent = '请通过下方链接完成登录。';
					}
				}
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
			if (title === '保存访问控制') message = '保存后会重载防火墙。';
			if (title === '保存守护进程设置') message = '修改守护进程参数会重启运行中的服务。';
			C.confirmAction(title, message + '操作可能中断通过 Tailscale 建立的管理连接，确定继续吗？',
				() => execute(title, action));
		}

		function service(action, title) {
			const call = () => api.service(action);
			if (action === 'start') execute(title, call);
			else confirm(title, call);
		}

		// 总览只使用已保存的组网设置，不读取其他标签页中的密钥或草稿。
		function reconnect() {
			execute('连接', () => api.up());
		}

		function connect() {
			function submit() {
				if (busy) return;
				const values = readFields(network);
				if (!values) return;
				network.auth_key.value = '';
				network.reset.checked = false;
				execute('连接', async () => {
					const result = await api.up(values);
					syncNetwork.saved(values);
					return result;
				});
			}
			if (network.reset.checked)
				C.confirmAction('重置并连接', '未指定的组网参数将恢复默认值，可能影响当前连接。', submit);
			else submit();
		}

		function save() {
			const values = readFields(daemon);
			if (values) confirm('保存守护进程设置', async () => {
				const result = await api.saveDaemon(values);
				syncDaemon.saved(values);
				return result;
			});
		}

		function saveAccess() {
			const values = readFields(access);
			if (values) confirm('保存访问控制', async () => {
				const result = await api.saveAccess(values);
				syncAccess.saved(values);
				return result;
			});
		}

		// LuCI 可能在挂载前触发首次轮询。首次请求也走同一入口，避免并发读取。
		let mounted = false, reading = false, lastRead = 0;
		function tick() {
			if (root.isConnected) mounted = true;
			else if (mounted) return poll.remove(tick);
			if (busy || reading || Date.now() - lastRead < 4000) return;
			lastRead = Date.now();
			if (logsVisible) diag.refreshLogs();
			reading = true;
			return refresh().finally(() => { reading = false; });
		}
		updateButtons();
		poll.add(tick, 5);
		tick();
		return root;
	}
});
