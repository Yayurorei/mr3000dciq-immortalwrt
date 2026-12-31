'use strict';
'require baseclass';
'require ui';

const backendLabels = {
	Running: '已连接',
	Stopped: '已断开',
	Starting: '连接中',
	Unavailable: '服务不可用',
	NeedsLogin: '需要登录',
	NeedsMachineAuth: '等待设备批准',
	NoState: '尚未就绪',
	InUseOtherUser: '其他用户正在使用'
};

// 节点名、错误信息和登录地址均来自外部，统一按纯文本写入节点。
function label(tag, value, cls) {
	const node = E(tag, cls ? { 'class': cls } : {});
	node.textContent = value == null ? '' : String(value);
	return node;
}

function button(title, click, cls) {
	const node = label('button', title, 'btn cbi-button ' + (cls || 'cbi-button-action'));
	node.type = 'button';
	node.addEventListener('click', click);
	return node;
}

function badge(text, tone) {
	return label('span', text, 'ts-badge' + (tone ? ' ' + tone : ''));
}

function bytes(value) {
	const size = Number(value);
	if (value == null || value === '' || !Number.isFinite(size) || size < 0)
		return '—';
	const units = [ 'B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB', 'EiB' ];
	const idx = Math.min(units.length - 1, Math.floor(Math.log2(Math.max(1, size)) / 10));
	return (size / Math.pow(1024, idx)).toFixed(idx ? 1 : 0) + ' ' + units[idx];
}

function addresses(peer) {
	return Array.isArray(peer && peer.ips) ? peer.ips.filter(Boolean) : [];
}

function hostname(peer) {
	return (peer && (peer.hostname || peer.dns_name)) || '—';
}

function stateText(s) {
	if (!s) return '读取中';
	if (!s.installed) return '未安装';
	if (!s.running) return '服务已停止';
	return backendLabels[s.backend_state] || '等待连接';
}

function campusStatus(s) {
	if (!s || !s.campus_pin_detected)
		return '未检测到校园网多拨放行规则';
	const port = s.campus_pin_port;
	if (!port)
		return '已检测到校园网分流，未指定入站端口';
	if (s.prefs && port !== s.prefs.port)
		return '多拨放行端口为 ' + port + '，与监听端口 ' + s.prefs.port + ' 不一致';
	return '校园网多拨已自动放行 Tailscale 出入站流量';
}

function connection(peer) {
	if (!peer.online) return '—';
	if (peer.direct || peer.cur_addr) return '直连';
	if (peer.relay) return 'DERP 中继 · ' + peer.relay;
	return peer.active ? '传输中' : '空闲';
}

function systemName(os) {
	switch (String(os || '').toLowerCase()) {
	case 'android': return '安卓';
	case 'darwin': case 'macos': return 'macOS';
	case 'ios': return 'iOS';
	case 'windows': return 'Windows';
	case 'linux': return 'Linux';
	default: return os || '—';
	}
}

// 两个时间都可能缺失或为 Go 零值，取最近一次有效记录。
function lastActive(peer) {
	let latest = 0;
	for (const value of [ peer.last_seen, peer.last_write ]) {
		const time = Date.parse(value);
		if (time > latest) latest = time;
	}
	return latest ? new Date(latest).toLocaleString('zh-CN', { hour12: false }) : '—';
}

function safeUrl(raw) {
	if (typeof raw !== 'string' || !/^https?:\/\/[^\s\\\x00-\x1f\x7f]+$/i.test(raw))
		return '';
	try {
		const url = new URL(raw);
		if (!url.username && !url.password)
			return url.href;
	} catch (err) {
		// 非法地址不生成可点击链接。
	}
	return '';
}

// 路由器常通过 HTTP 管理，剪贴板 API 不可用时保留手动复制降级。
async function copyUrl(input, feedback) {
	try {
		await navigator.clipboard.writeText(input.value);
	} catch (err) {
		input.focus();
		input.select();
		try {
			if (!document.execCommand('copy'))
				throw new Error();
		} catch (failure) {
			feedback.textContent = '链接已选中，请手动复制。';
			return;
		}
	}
	feedback.textContent = '已复制登录链接。';
}

function confirmAction(title, message, proceed) {
	ui.showModal(title, [
		label('p', message),
		E('div', { 'class': 'right' }, [
			button('取消', () => ui.hideModal(), 'cbi-button-neutral'),
			' ',
			button('确认' + title, () => {
				ui.hideModal();
				proceed();
			}, 'cbi-button-negative')
		])
	]);
}

function buildLoginBanner(raw, onConnect) {
	const url = safeUrl(raw);
	const banner = E('div', { 'class': 'alert-message info ts-login-banner' }, [
		E('div', { 'class': 'ts-login-title' }, [ label('strong', '需要登录 Tailscale') ])
	]);
	if (!url) {
		banner.appendChild(label('p', raw
			? '登录地址无效，请检查控制服务器设置。'
			: '请点击「连接并获取登录链接」，然后在浏览器中完成设备授权。'));
		banner.appendChild(button('连接并获取登录链接', onConnect, 'cbi-button-apply ts-action'));
		return banner;
	}
	if (url.startsWith('http://'))
		banner.appendChild(label('p', '注意：此登录地址使用明文 HTTP，请先确认控制服务器与网络环境可信。', 'ts-warn-text'));

	const link = label('a', '打开登录链接 ↗', 'btn cbi-button cbi-button-apply');
	link.href = url;
	link.target = '_blank';
	link.rel = 'noopener noreferrer';
	link.referrerPolicy = 'no-referrer';

	const input = E('input', {
		type: 'text',
		readonly: 'readonly',
		'class': 'cbi-input-text ts-login-input',
		'aria-label': '登录链接'
	});
	input.value = url;

	const feedback = label('div', '授权完成后本页会自动更新。请勿向他人分享此链接。', 'ts-muted');
	feedback.setAttribute('role', 'status');

	banner.appendChild(E('div', { 'class': 'ts-login-row' }, [
		input,
		link,
		button('复制链接', () => copyUrl(input, feedback), 'cbi-button-action')
	]));
	banner.appendChild(feedback);
	return banner;
}

// 渲染本机与全部对等节点的原生 LuCI table，仅在快照变化时重建 DOM。
function createPeersView() {
	const host = E('div', { 'class': 'ts-peers-wrap' });
	let lastSnapshot = '';

	function renderTable(self, peers) {
		const titles = [ '主机名', '组网地址', '操作系统', '连接方式', '接收 / 发送', '最后活跃时间', '状态' ];
		const rows = [
			E('tr', { 'class': 'tr table-titles' }, titles.map(t => label('th', t, 'th')))
		];

		function addRow(peer, isLocal) {
			const nameCell = E('td', { 'class': 'td', 'data-title': titles[0] }, [
				label('bdi', hostname(peer))
			]);
			if (isLocal)
				nameCell.appendChild(label('span', '本机', 'ts-tag'));
			if (peer.exit_node || peer.exit_node_option)
				nameCell.appendChild(label('span', peer.exit_node ? '当前出口节点' : '可作出口节点', 'ts-tag'));

			const ips = addresses(peer);
			const ipCell = E('td', { 'class': 'td ts-mono', 'data-title': titles[1] },
				(ips.length ? ips : [ '—' ]).map(ip => label('div', ip)));
			const osCell = label('td', systemName(peer.os), 'td');
			osCell.setAttribute('data-title', titles[2]);
			const connCell = label('td', isLocal ? '本机' : connection(peer), 'td');
			connCell.setAttribute('data-title', titles[3]);
			const trafficCell = label('td', bytes(peer.rx_bytes) + ' / ' + bytes(peer.tx_bytes), 'td ts-mono');
			trafficCell.setAttribute('data-title', titles[4]);
			const activeCell = label('td', lastActive(peer), 'td');
			activeCell.setAttribute('data-title', titles[5]);
			const stateCell = E('td', { 'class': 'td', 'data-title': titles[6] }, [
				badge(peer.online ? '在线' : '离线', peer.online ? 'ts-ok' : '')
			]);

			rows.push(E('tr', { 'class': 'tr' }, [
				nameCell, ipCell, osCell, connCell, trafficCell, activeCell, stateCell
			]));
		}

		if (self) addRow(self, true);
		peers.forEach(peer => addRow(peer, false));

		if (rows.length === 1)
			return E('div', { 'class': 'cbi-section-descr ts-empty' }, '暂无节点，连接 Tailscale 网络后将在此显示本机与全部对等节点。');
		return E('table', { 'class': 'table ts-peer-table', 'aria-label': 'Tailscale 节点列表' }, rows);
	}

	function update(s) {
		const peers = Array.isArray(s && s.peers) ? s.peers : Object.values((s && s.peers) || {});
		const self = s && s.self && (s.self.hostname || s.self.dns_name || addresses(s.self).length || s.self.online)
			? s.self : null;
		const snapshot = JSON.stringify([ self, peers ]);
		if (snapshot === lastSnapshot)
			return;
		lastSnapshot = snapshot;
		host.replaceChildren(renderTable(self, peers));
	}

	return { element: host, update };
}

// 顶部运行状态区：原生 cbi-section + 原生 table + 原生 cbi-button 操作栏 + 登录链接横幅。
function createStatusSection(actions, readonly) {
	let currentState = null;
	let isBusy = false;
	let lastLogin = null;

	const valService = E('td', { 'class': 'td left' }, [ badge('读取中') ]);
	const valIp = E('td', { 'class': 'td left ts-mono' }, '—');
	const valPeers = E('td', { 'class': 'td left' }, '—');
	const valAccel = E('td', { 'class': 'td left' }, '—');

	const statusTable = E('table', { 'class': 'table ts-status-table' }, [
		E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td left', 'width': '33%' }, '服务与连接状态'),
			valService
		]),
		E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td left', 'width': '33%' }, 'Tailscale 虚拟 IP / 主机名'),
			valIp
		]),
		E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td left', 'width': '33%' }, '在线节点'),
			valPeers
		]),
		E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td left', 'width': '33%' }, '硬件加速与校园网多拨'),
			valAccel
		])
	]);

	const startBtn = button('启动', () => actions.service('start', '启动'), 'cbi-button-action');
	const stopBtn = button('停止', () => actions.service('stop', '停止'), 'cbi-button-reset');
	const restartBtn = button('重启', () => actions.service('restart', '重启'), 'cbi-button-action');
	const upBtn = button('连接', () => actions.reconnect(), 'cbi-button-apply');
	upBtn.title = '使用已保存的组网设置连接';
	const downBtn = button('断开', () => actions.down(), 'cbi-button-action');
	const logoutBtn = button('注销', () => actions.logout(), 'cbi-button-negative');

	const toolbar = E('div', { 'class': 'ts-toolbar' }, [
		startBtn, stopBtn, restartBtn, upBtn, downBtn, logoutBtn
	]);

	const warningBox = E('div', { 'class': 'alert-message warning ts-hidden', role: 'alert' });
	const loginBox = E('div');

	const element = E('div', { 'class': 'cbi-section ts-status-section' }, [
		E('h3', {}, '运行状态'),
		warningBox,
		statusTable,
		loginBox,
		toolbar
	]);

	function syncButtons() {
		const locked = readonly || isBusy || !currentState || !currentState.installed;
		const running = !!(currentState && currentState.running);
		startBtn.disabled = locked || running;
		upBtn.disabled = locked;
		stopBtn.disabled = restartBtn.disabled = logoutBtn.disabled = locked || !running;
		downBtn.disabled = locked || !running || currentState.backend_state === 'Stopped';
		loginBox.querySelectorAll('.ts-action').forEach(btn => { btn.disabled = locked; });
		element.setAttribute('aria-busy', String(isBusy));
	}

	// 同一登录链接保持原有输入框实例，避免轮询打断用户选中复制。
	function showLoginUrl(url) {
		if (url === lastLogin)
			return;
		lastLogin = url;
		if (url === null)
			loginBox.replaceChildren();
		else
			loginBox.replaceChildren(buildLoginBanner(url, () => actions.reconnect()));
		syncButtons();
	}

	function setWarning(message) {
		if (!message) {
			warningBox.textContent = '';
			warningBox.classList.add('ts-hidden');
		} else {
			warningBox.textContent = message;
			warningBox.classList.remove('ts-hidden');
		}
	}

	function setBusy(busy) {
		isBusy = !!busy;
		syncButtons();
	}

	function update(s, pendingUrl) {
		currentState = s;
		const peers = Array.isArray(s.peers) ? s.peers : Object.values(s.peers || {});
		const local = s.self || {};
		const hasSelf = !!(local.hostname || local.dns_name || addresses(local).length || local.online);
		const ips = addresses(local);
		const online = peers.filter(p => p.online).length + (local.online ? 1 : 0);
		const total = peers.length + (hasSelf ? 1 : 0);

		const runTone = s.running && s.backend_state === 'Running' ? 'ts-ok' : 'ts-warn';
		const runPrefix = s.running ? '运行中' : (s.installed ? '已停止' : '未安装');
		const bootLabel = s.enabled ? '开机自启' : '手动启动';
		const verLabel = s.version ? (' · 版本 ' + s.version) : '';
		valService.replaceChildren(
			badge(runPrefix + ' · ' + stateText(s), runTone),
			label('span', ' ' + bootLabel + verLabel, 'ts-muted')
		);

		valIp.replaceChildren(
			label('span', ips.length ? ips.join(' / ') : '—'),
			label('span', hasSelf ? ('（' + hostname(local) + '）') : '', 'ts-muted')
		);

		valPeers.textContent = online + ' / ' + total + (hasSelf ? '（含本机）' : '（远端节点）');

		const portMismatch = s.campus_pin_detected && s.campus_pin_port && s.prefs && s.campus_pin_port !== s.prefs.port;
		valAccel.replaceChildren(
			badge(s.hnat_bypass ? 'HNAT 旁路已就绪' : '未检测到 HNAT 旁路', s.hnat_bypass ? 'ts-ok' : 'ts-warn'),
			label('span', ' ' + campusStatus(s), portMismatch ? 'ts-warn-text' : 'ts-muted')
		);

		if (!s.installed && !s._load_error)
			setWarning('未检测到 Tailscale 二进制文件（/usr/sbin/tailscale 或 /usr/sbin/tailscaled）。');
		else if (!s._load_error)
			setWarning('');

		if (s.running && s.backend_state === 'NeedsLogin')
			showLoginUrl(s.auth_url || pendingUrl || '');
		else if (!s.running || ![ 'Starting', 'Unavailable' ].includes(s.backend_state) || !pendingUrl)
			showLoginUrl(null);

		syncButtons();
	}

	syncButtons();
	return { element, update, setBusy, setWarning, showLoginUrl };
}

return baseclass.extend({
	label,
	button,
	badge,
	bytes,
	addresses,
	hostname,
	stateText,
	campusStatus,
	confirmAction,
	createPeersView,
	createStatusSection
});
