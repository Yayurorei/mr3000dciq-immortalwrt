'use strict';
'require baseclass';
'require tailscale.components as C';
'require tailscale.api as api';

function listText(values) {
	return Array.isArray(values) ? values.filter(Boolean).join('、') || '—' : '—';
}

// 只更新数值，轮询时保留页面和日志窗口。
function createPanel(title) {
	const panel = E('section', { 'class': 'ts-checklist' }, [ C.label('h3', title) ]);

	function row(name, value) {
		panel.appendChild(E('div', { 'class': 'ts-row ts-header' }, [
			C.label('span', name, 'ts-note'), value
		]));
		return value;
	}

	function metric(name) {
		const node = row(name, C.label('span', '—'));
		return value => {
			const text = value == null ? '—' : String(value);
			if (node.textContent !== text) node.textContent = text;
		};
	}

	// 缺少检查结果时显示未知，避免误报为关闭。
	function check(name, yes, no, offTone) {
		const node = row(name, C.pill('未知'));
		return value => {
			const text = value == null ? '未知' : (value ? yes : no);
			if (node.textContent === text) return;
			node.textContent = text;
			node.className = 'ts-pill ' + (value == null ? '' : (value ? 'ts-ok' : offTone || ''));
		};
	}

	return { panel, metric, check };
}

function create() {
	const nic = createPanel('网卡 tailscale0');
	const state = nic.metric('接口状态');
	const mtu = nic.metric('最大传输单元（MTU）');
	const ipv4 = nic.metric('IPv4 地址');
	const ipv6 = nic.metric('IPv6 地址');
	const rx = nic.metric('累计接收');
	const tx = nic.metric('累计发送');

	const firewall = createPanel('防火墙与硬件加速');
	const zone = firewall.check('Tailscale 防火墙区域', '已启用', '未启用', 'ts-warn');
	const toLan = firewall.check('组网设备访问局域网', '允许', '未放行');
	const toTs = firewall.check('局域网访问组网设备', '允许', '未放行');
	const toWan = firewall.check('组网设备访问外网', '允许', '未放行');
	const masq = firewall.check('地址伪装', '已开启', '已关闭');
	const wan = firewall.metric('外网区域');
	const outlets = firewall.metric('已放行的出口');
	const campus = firewall.check('校园网出口绑定规则', '已检测到', '未检测到');
	const port = firewall.metric('校园网入站端口');
	const bypass = firewall.check('HNAT 旁路表', '已检测到', '未检测到', 'ts-warn');

	function update(s) {
		const iface = s.iface || {};
		state(iface.exists == null ? '未知' : !iface.exists ? '未创建' :
			(iface.up ? '已启用' : '已停用'));
		mtu(iface.exists ? iface.mtu : null);
		ipv4(listText(iface.exists && iface.ipv4));
		ipv6(listText(iface.exists && iface.ipv6));
		rx(C.bytes(iface.exists ? iface.rx_bytes : null));
		tx(C.bytes(iface.exists ? iface.tx_bytes : null));

		const access = s.access_control || {};
		zone(access.zone_active);
		toLan(access.ts_to_lan);
		toTs(access.lan_to_ts);
		toWan(access.ts_to_wan);
		masq(access.masq);
		wan(listText(s.wan_zones));
		outlets(listText(s.allowed_wan_zones));
		campus(s.campus_pin_detected);
		port(s.campus_pin_port ? s.campus_pin_port +
			(s.prefs && s.campus_pin_port !== s.prefs.port ? '（与监听端口不一致）' : '') : null);
		bypass(s.hnat_bypass);
	}

	const refresh = C.button('刷新日志', refreshLogs);
	const error = E('div', { 'class': 'ts-error', role: 'status' });
	const log = E('pre', {
		'aria-label': '实时日志', tabindex: '0', 'class': 'ts-log'
	});
	const element = E('div', { 'class': 'ts-panel' }, [
		E('div', { 'class': 'ts-grid' }, [ nic.panel, firewall.panel ]),
		E('div', { 'class': 'ts-row ts-footer' }, [
			C.label('h3', '实时日志'), C.label('span', '最近 120 行 · 每 5 秒刷新', 'ts-note'), refresh
		]),
		error, log
	]);

	// 手动刷新和轮询共用一个入口，读取失败时保留上次的日志。
	let reading = false;
	async function refreshLogs() {
		if (reading) return;
		reading = true;
		refresh.disabled = true;
		try {
			const result = await api.logs();
			if (!result || !result.ok || !Array.isArray(result.lines)) throw new Error();
			error.textContent = '';
			const text = result.lines.join('\n') || '暂无日志';
			if (log.textContent === text) return;

			// 仅在原本位于底部时跟随新日志，向上翻阅时保持原位。
			const top = log.scrollTop;
			const follow = log.scrollHeight - log.clientHeight - top <= 2;
			log.textContent = text;
			log.scrollTop = follow ? log.scrollHeight : top;
		} catch (err) {
			error.textContent = '日志读取失败，请稍后重试。';
		} finally {
			reading = false;
			refresh.disabled = false;
		}
	}

	return { element, update, refreshLogs };
}

return baseclass.extend({ create });
