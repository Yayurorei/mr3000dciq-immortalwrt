'use strict';
'require baseclass';
'require tailscale.api as api';
'require tailscale.status as S';

function listText(values) {
	return Array.isArray(values) ? values.filter(Boolean).join('、') || '—' : '—';
}

// 使用原生 LuCI table 展示诊断指标，轮询时仅更新变化单元格，保留日志滚动位置。
function createTablePanel(title) {
	const table = E('table', { 'class': 'table ts-diag-table' });
	const wrapper = E('div', { 'class': 'ts-diag-block' }, [
		S.label('h4', title),
		table
	]);

	function row(name, valueNode) {
		table.appendChild(E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td left', 'width': '40%' }, name),
			E('td', { 'class': 'td left' }, [ valueNode ])
		]));
		return valueNode;
	}

	function metric(name, mono) {
		const node = row(name, S.label('span', '—', mono ? 'ts-mono' : ''));
		return value => {
			const text = value == null ? '—' : String(value);
			if (node.textContent !== text)
				node.textContent = text;
		};
	}

	// 缺少检查结果时显示未知，避免误报为关闭。
	function check(name, yes, no, offTone) {
		const node = row(name, S.badge('未知'));
		return value => {
			const text = value == null ? '未知' : (value ? yes : no);
			const cls = 'ts-badge' + (value == null ? '' : (value ? ' ts-ok' : (offTone ? ' ' + offTone : '')));
			if (node.textContent !== text)
				node.textContent = text;
			if (node.className !== cls)
				node.className = cls;
		};
	}

	return { element: wrapper, metric, check };
}

function create() {
	const nic = createTablePanel('网卡 tailscale0');
	const ifaceState = nic.metric('接口状态');
	const mtu = nic.metric('最大传输单元（MTU）', true);
	const ipv4 = nic.metric('IPv4 地址', true);
	const ipv6 = nic.metric('IPv6 地址', true);
	const rx = nic.metric('累计接收', true);
	const tx = nic.metric('累计发送', true);

	const fw = createTablePanel('防火墙与硬件加速检查');
	const zone = fw.check('Tailscale 防火墙区域（tailscale_ui）', '已启用', '未启用', 'ts-warn');
	const toLan = fw.check('组网设备访问局域网', '允许', '未放行');
	const toTs = fw.check('局域网访问组网设备', '允许', '未放行');
	const toWan = fw.check('组网设备访问外网', '允许', '未放行');
	const masq = fw.check('地址伪装（MASQ / MSS 钳制）', '已开启', '已关闭');
	const wan = fw.metric('检测到的外网区域');
	const outlets = fw.metric('已放行的外网出口');
	const campus = fw.check('校园网多拨放行规则', '已检测到', '未检测到');
	const port = fw.metric('校园网入站端口', true);
	const bypass = fw.check('HNAT 旁路表（tunnel_hnat_bypass）', '已检测到', '未检测到', 'ts-warn');

	function update(s) {
		const iface = (s && s.iface) || {};
		ifaceState(iface.exists == null ? '未知' : !iface.exists ? '未创建' : (iface.up ? '已启用' : '已停用'));
		mtu(iface.exists ? iface.mtu : null);
		ipv4(listText(iface.exists && iface.ipv4));
		ipv6(listText(iface.exists && iface.ipv6));
		rx(S.bytes(iface.exists ? iface.rx_bytes : null));
		tx(S.bytes(iface.exists ? iface.tx_bytes : null));

		const access = (s && s.access_control) || {};
		zone(access.zone_active);
		toLan(access.ts_to_lan);
		toTs(access.lan_to_ts);
		toWan(access.ts_to_wan);
		masq(access.masq);
		wan(listText(s && s.wan_zones));
		outlets(listText(s && s.allowed_wan_zones));
		campus(s && s.campus_pin_detected);
		port(s && s.campus_pin_port
			? s.campus_pin_port + (s.prefs && s.campus_pin_port !== s.prefs.port ? '（与监听端口不一致）' : '')
			: null);
		bypass(s && s.hnat_bypass);
	}

	const refreshBtn = S.button('刷新日志', refreshLogs, 'cbi-button-action');
	const errorBox = E('div', { 'class': 'alert-message warning ts-hidden', role: 'status' });
	const logPre = E('pre', {
		'class': 'ts-log',
		'aria-label': '实时日志',
		tabindex: '0'
	}, '切换至此标签页后自动加载日志…');

	const element = E('div', { 'class': 'ts-diag-wrap' }, [
		nic.element,
		fw.element,
		E('div', { 'class': 'ts-diag-block' }, [
			E('div', { 'class': 'ts-diag-header' }, [
				S.label('h4', '实时脱敏日志'),
				S.label('span', '最近 120 行 · 每 5 秒自动刷新', 'ts-muted'),
				refreshBtn
			]),
			errorBox,
			logPre
		])
	]);

	// 手动刷新与轮询共用同一入口，读取失败时保留上次日志内容。
	let reading = false;
	async function refreshLogs() {
		if (reading) return;
		reading = true;
		refreshBtn.disabled = true;
		try {
			const res = await api.logs();
			if (!res || !res.ok || !Array.isArray(res.lines))
				throw new Error();
			errorBox.textContent = '';
			errorBox.classList.add('ts-hidden');
			const text = res.lines.join('\n') || '暂无 Tailscale 日志。';
			if (logPre.textContent === text)
				return;

			// 仅在原本位于底部时自动跟随新日志，向上翻阅时保持原位。
			const top = logPre.scrollTop;
			const follow = logPre.scrollHeight - logPre.clientHeight - top <= 4;
			logPre.textContent = text;
			logPre.scrollTop = follow ? logPre.scrollHeight : top;
		} catch (err) {
			errorBox.textContent = '日志读取失败，请稍后重试。';
			errorBox.classList.remove('ts-hidden');
		} finally {
			reading = false;
			refreshBtn.disabled = false;
		}
	}

	return { element, update, refreshLogs };
}

return baseclass.extend({ create });
