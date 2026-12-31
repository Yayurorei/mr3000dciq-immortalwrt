'use strict';
'require baseclass';
'require ui';

// 节点、错误和登录地址均来自外部，统一按纯文本写入。
function label(tag, value, cls) {
	const node = E(tag, cls ? { 'class': cls } : {});
	node.textContent = value == null ? '' : String(value);
	return node;
}

function button(title, click, kind) {
	const node = label('button', title, 'ts-button ' + (kind || ''));
	node.type = 'button';
	node.addEventListener('click', click);
	return node;
}

function pill(title, tone) {
	return label('span', title, 'ts-pill ' + (tone || ''));
}

function bytes(value) {
	const size = Number(value);
	if (value == null || value === '' || !Number.isFinite(size) || size < 0) return '—';
	const units = [ 'B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB', 'EiB' ];
	const index = Math.min(units.length - 1, Math.floor(Math.log2(Math.max(1, size)) / 10));
	return (size / Math.pow(1024, index)).toFixed(index ? 1 : 0) + ' ' + units[index];
}

function addresses(peer) {
	return Array.isArray(peer.ips) ? peer.ips.filter(Boolean) : [];
}

function hostname(peer) {
	return peer.hostname || peer.dns_name || '—';
}

function campusStatus(s) {
	if (!s.campus_pin_detected) return '未检测到校园网多拨放行规则';
	const port = s.campus_pin_port;
	if (!port) return '已检测到校园网分流，未指定入站端口';
	if (s.prefs && port !== s.prefs.port)
		return '多拨放行的端口为 ' + port + '，与监听端口 ' + s.prefs.port + ' 不一致';
	return '校园网多拨已自动放行 Tailscale 出入站流量';
}

function connection(peer) {
	if (!peer.online) return '—';
	if (peer.direct || peer.cur_addr) return '直连';
	if (peer.relay) return 'DERP 中继 · ' + peer.relay;
	return peer.active ? '传输中' : '空闲';
}

function systemName(os) {
	switch (String(os).toLowerCase()) {
	case 'android': return '安卓';
	case 'darwin': case 'macos': return 'macOS';
	case 'ios': return 'iOS';
	case 'windows': return 'Windows';
	case 'linux': return 'Linux';
	default: return os || '—';
	}
}

// 两个时间都可能缺失或为 Go 的零值，取最近一次有效记录。
function lastActive(peer) {
	let latest = 0;
	for (const value of [ peer.last_seen, peer.last_write ]) {
		const time = Date.parse(value);
		if (time > latest) latest = time;
	}
	return latest ? new Date(latest).toLocaleString('zh-CN', { hour12: false }) : '—';
}

function nodeTable(self, peers) {
	const titles = [ '主机名', '组网地址', '操作系统', '连接方式', '接收 / 发送', '最后活跃时间', '状态' ];
	const body = E('tbody');
	function append(peer, local) {
		const name = E('td', {}, [ label('bdi', hostname(peer)) ]);
		if (local) name.appendChild(label('span', '本机', 'ts-local'));
		if (peer.exit_node || peer.exit_node_option)
			name.appendChild(label('span', peer.exit_node ? '当前出口节点' : '可作出口节点', 'ts-local'));
		const ips = addresses(peer);
		const cells = [
			name,
			E('td', { 'class': 'ts-ips' }, (ips.length ? ips : [ '—' ]).map(ip => label('div', ip))),
			label('td', systemName(peer.os)),
			label('td', local ? '本机' : connection(peer)),
			label('td', bytes(peer.rx_bytes) + ' / ' + bytes(peer.tx_bytes), 'ts-traffic'),
			label('td', lastActive(peer)),
			E('td', {}, [ pill(peer.online ? '在线' : '离线', peer.online ? 'ts-ok' : '') ])
		];
		cells.forEach((cell, i) => cell.setAttribute('data-title', titles[i]));
		body.appendChild(E('tr', {}, cells));
	}
	if (self) append(self, true);
	peers.forEach(peer => append(peer, false));
	if (!body.childElementCount) return label('div', '暂无节点，连接网络后将在这里显示。', 'ts-empty');
	return E('table', { 'class': 'ts-table', 'aria-label': 'Tailscale 节点' }, [
		E('thead', {}, [ E('tr', {}, titles.map(title => label('th', title))) ]), body
	]);
}

// 路由器常通过 HTTP 管理，剪贴板 API 不可用时保留手动复制入口。
async function copy(input, feedback) {
	try {
		await navigator.clipboard.writeText(input.value);
	} catch (err) {
		input.focus();
		input.select();
		try {
			if (!document.execCommand('copy')) throw new Error();
		} catch (failure) {
			feedback.textContent = '链接已选中，请手动复制。';
			return;
		}
	}
	feedback.textContent = '已复制登录链接。';
}

function safeUrl(raw) {
	if (typeof raw !== 'string' || !/^https?:\/\/[^\s\\\x00-\x1f\x7f]+$/i.test(raw)) return '';
	try {
		const url = new URL(raw);
		if (!url.username && !url.password) return url.href;
	} catch (err) {
		// 非法地址不生成链接。
	}
	return '';
}

function loginBanner(raw, connect) {
	const url = safeUrl(raw);
	const banner = E('section', { 'class': 'ts-panel ts-login' }, [
		label('strong', '需要登录 Tailscale')
	]);
	if (!url) {
		banner.appendChild(label('div', raw ? '登录地址无效，请检查控制服务器。' :
			'请点击「连接并获取登录链接」，然后在浏览器中完成授权。'));
		banner.appendChild(button('连接并获取登录链接', connect, 'ts-primary ts-action'));
		return banner;
	}
	const link = label('a', '打开登录链接 ↗', 'ts-button ts-primary');
	link.href = url;
	link.target = '_blank';
	link.rel = 'noopener noreferrer';
	link.referrerPolicy = 'no-referrer';
	if (link.protocol === 'http:')
		banner.appendChild(label('div', '此地址使用明文 HTTP，请先确认控制服务器与网络可信。', 'ts-warn'));
	const input = E('input', { type: 'text', readonly: '', 'aria-label': '登录链接' });
	input.value = url;
	const feedback = label('div', '授权后本页会自动更新。请勿分享此链接。', 'ts-note');
	feedback.setAttribute('role', 'status');
	banner.appendChild(E('div', { 'class': 'ts-row' }, [
		input, link, button('复制链接', () => copy(input, feedback))
	]));
	banner.appendChild(feedback);
	return banner;
}

// 控件与标签一并创建，调用方通过键名读取控件。
function field(controls, key, title, options) {
	const opts = options || {};
	const type = opts.type || 'text';
	const check = type === 'checkbox';
	const input = opts.choices ? E('select') : E('input', { type: type });
	if (opts.choices) {
		input.required = true;
		opts.choices.forEach(choice => input.add(new Option(choice[1], choice[0])));
	}
	input.id = 'ts-' + key;
	input.autocomplete = type === 'password' ? 'new-password' : 'off';
	if (opts.placeholder) input.placeholder = opts.placeholder;
	if (type === 'number') {
		input.min = '1';
		input.max = '65535';
		input.required = true;
	}
	controls[key] = input;
	const caption = label('label', title);
	caption.htmlFor = input.id;
	const row = E('div', { 'class': check ? 'ts-field ts-check' : 'ts-field' },
		check ? [ input, caption ] : [ caption, input ]);
	if (opts.note) row.appendChild(label('small', opts.note, 'ts-note'));
	return row;
}

function confirmAction(title, message, proceed) {
	ui.showModal(title, [
		label('p', message),
		E('div', { 'class': 'right' }, [
			button('取消', () => ui.hideModal(), 'btn'),
			button('确认' + title, () => {
				ui.hideModal();
				proceed();
			}, 'btn cbi-button-negative')
		])
	]);
}

return baseclass.extend({
	label, button, pill, bytes, addresses, hostname, campusStatus, nodeTable, copy, loginBanner, field, confirmAction,

	kpi: function(title, value, detail) {
		return E('div', { 'class': 'ts-panel ts-kpi' }, [
			label('span', title, 'ts-note'), label('strong', value), label('span', detail, 'ts-note')
		]);
	}
});
