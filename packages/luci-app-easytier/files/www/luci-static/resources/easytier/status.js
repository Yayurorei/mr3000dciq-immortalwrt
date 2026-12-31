'use strict';
'require baseclass';
'require poll';
'require easytier.api as api';

var MODE_NAMES = {
	uci: '常规参数（UCI）',
	toml: '自定义 TOML 文件',
	server: '远程配置服务器'
};

var ACCESS_KEYS = [ 'ac_et_to_lan', 'ac_lan_to_et', 'ac_et_to_wan', 'ac_masq' ];

var NAT_NAMES = {
	unknown: '未知',
	openinternet: '开放网络',
	open: '开放网络',
	nopat: '无端口转换',
	fullcone: '完全锥形',
	restricted: '受限锥形',
	restrictedcone: '受限锥形',
	portrestricted: '端口受限锥形',
	portrestrictedcone: '端口受限锥形',
	symmetric: '对称型',
	symudpfirewall: '对称型 UDP 防火墙',
	symmetricudpfirewall: '对称型 UDP 防火墙',
	symmetriceasyinc: '对称型（端口递增）',
	symmetriceasydec: '对称型（端口递减）',
	blocked: '已阻断'
};

// 所有来自外部节点的文本统一使用文本节点渲染，避免 HTML 注入。
function text(value) {
	return document.createTextNode(value == null || value === '' ? '—' : String(value));
}

function badge(label, tone) {
	return E('span', { 'class': 'et-badge et-' + (tone || 'neutral') }, [ text(label) ]);
}

function modeLabel(mode) {
	return MODE_NAMES[mode] || MODE_NAMES.uci;
}

function numeric(value) {
	return value != null && String(value).trim() !== '' && Number.isFinite(Number(value)) && Number(value) >= 0;
}

// easytier-cli 可能直接返回带单位的字符串，非纯数字时原样显示。
function bytes(value) {
	if (!numeric(value)) return value === '-' ? '—' : value;
	var units = [ 'B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB' ];
	var n = Number(value), i = 0;
	while (n >= 1024 && i < units.length - 1) {
		n /= 1024;
		i++;
	}
	return Number(n.toFixed(i ? 2 : 0)) + ' ' + units[i];
}

function latency(value) {
	if (!numeric(value)) return value === '-' ? '—' : value;
	return Number(Number(value).toFixed(2)) + ' ms';
}

function loss(value) {
	if (!numeric(value)) return value === '-' ? '—' : value;
	return Number((Number(value) * 100).toFixed(1)) + '%';
}

function direct(peer) {
	return /^p2p$/i.test(peer.cost) || Number(peer.cost) === 1;
}

function relayed(peer) {
	return /^relay/i.test(peer.cost) || Number(peer.cost) > 1;
}

function connection(peer) {
	if (direct(peer)) return badge('直连 P2P', 'good');
	if (relayed(peer)) return badge('中继 Relay', 'accent');
	return badge('未知', 'neutral');
}

function nat(value) {
	var key = String(value || '').toLowerCase().replace(/[\s_-]/g, '').replace(/nat$/, '');
	return Object.prototype.hasOwnProperty.call(NAT_NAMES, key) ? NAT_NAMES[key] : '未知';
}

// 使用 OpenWrt / LuCI 原生表格结构，自动适配桌面端和移动端主题。
function nativeTable(headers, rows, emptyText) {
	var bodyRows;
	if (!rows.length) {
		bodyRows = [
			E('tr', { 'class': 'tr placeholder' }, [
				E('td', { 'class': 'td', 'colspan': String(headers.length) }, [
					E('em', {}, [ text(emptyText) ])
				])
			])
		];
	}
	else {
		bodyRows = rows.map(function(row, idx) {
			return E('tr', { 'class': 'tr cbi-rowstyle-' + ((idx % 2) + 1) }, row.map(function(cell, colIdx) {
				return E('td', { 'class': 'td', 'data-title': headers[colIdx] }, [
					cell instanceof Node ? cell : text(cell)
				]);
			}));
		});
	}

	return E('table', { 'class': 'table cbi-section-table' }, [
		E('tr', { 'class': 'tr table-titles' }, headers.map(function(h) {
			return E('th', { 'class': 'th' }, [ text(h) ]);
		}))
	].concat(bodyRows));
}

// 使用原生键值表格展示摘要或状态清单。
function kvTable(rows) {
	return E('table', { 'class': 'table' }, rows.map(function(pair) {
		return E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td left', 'width': '33%' }, [ E('strong', {}, [ text(pair[0]) ]) ]),
			E('td', { 'class': 'td left' }, [ pair[1] instanceof Node ? pair[1] : text(pair[1]) ])
		]);
	}));
}

// 仅对同一网卡相邻两次有效计数差值计算实时速率，重建网卡或计数回退时重置采样。
function createTrafficMeter() {
	var last = null;
	return function(iface) {
		var now = performance.now();
		function rate(key) {
			if (!last || !iface.present || last.name !== iface.name || now <= last.time ||
				!numeric(iface[key]) || !numeric(last[key]) || +iface[key] < +last[key])
				return '等待采样';
			return bytes((iface[key] - last[key]) * 1000 / (now - last.time)) + '/秒';
		}
		var result = {
			rxRate: rate('rx_bytes'),
			txRate: rate('tx_bytes'),
			rxTotal: iface.present ? (bytes(iface.rx_bytes) || '—') : '—',
			txTotal: iface.present ? (bytes(iface.tx_bytes) || '—') : '—'
		};
		last = iface.present ? {
			name: iface.name,
			time: now,
			rx_bytes: iface.rx_bytes,
			tx_bytes: iface.tx_bytes
		} : null;
		return result;
	};
}

// 解析对等节点列表，剔除 CLI 输出中的本机条目，只统计远端在线节点。
function splitPeers(data) {
	var all = Array.isArray(data.peers) ? data.peers.filter(Boolean) : [];
	var local = all.find(function(p) { return /^local$/i.test(p.cost); }) || {};
	var remote = all.filter(function(p) { return !/^local$/i.test(p.cost); });
	return { local: local, remote: remote };
}

// 顶部运行状态区：原生 cbi-section + 原生 table + 原生 cbi-button 快捷操作栏。
function createSummary(onAction, readonly) {
	var tableHost = E('div', {});
	var freshness = E('span', { 'class': 'et-freshness' }, [ text('正在读取状态…') ]);

	var buttons = [
		{ name: 'start', label: '启动', cls: 'cbi-button cbi-button-apply' },
		{ name: 'stop', label: '停止', cls: 'cbi-button cbi-button-negative' },
		{ name: 'restart', label: '重启', cls: 'cbi-button cbi-button-action' }
	].map(function(item) {
		var btn = E('button', {
			'type': 'button',
			'class': item.cls,
			'disabled': readonly ? 'disabled' : null,
			'click': function() { onAction(item.name); }
		}, [ text(item.label) ]);
		return btn;
	});

	var actionChildren = readonly
		? [ badge('只读模式', 'neutral') ]
		: buttons;

	var el = E('div', { 'class': 'cbi-section' }, [
		E('h3', {}, [ text('运行状态') ]),
		tableHost,
		E('div', { 'class': 'et-toolbar' }, [
			E('div', { 'class': 'et-toolbar-actions' }, actionChildren),
			freshness
		])
	]);

	function update(data) {
		var peerInfo = splitPeers(data);
		var peers = peerInfo.remote;
		var local = peerInfo.local;
		var node = data.node || {};
		var iface = data.iface || {};
		var ac = data.access_control || {};
		var cfg = data.config || {};
		var devName = iface.name || cfg.dev_name || 'easytier0';
		var linkText = !iface.present ? '未检测到接口' : iface.up ? '已连接' : '未启用';
		var address = iface.ipv4 || node.ipv4_addr || node.ipv4 || local.ipv4 || '—';
		var hostName = node.hostname || local.hostname || cfg.hostname || '—';
		var stateText = !data.installed ? '未安装' : data.running ? '运行中' : '已停止';
		var stateTone = !data.installed ? 'warn' : data.running ? 'good' : 'neutral';
		var version = data.version || node.version || '未知';
		var directCount = peers.filter(direct).length;
		var relayedCount = peers.filter(relayed).length;
		var lanActive = ac.zone_active && ac.et_to_lan;

		tableHost.replaceChildren(kvTable([
			[ '服务状态', E('span', {}, [
				badge(stateText, stateTone),
				text('  ' + devName + '（' + linkText + '）')
			]) ],
			[ '虚拟 IP / 主机名', address + '  /  ' + hostName ],
			[ '在线对等节点', peers.length + ' 个（直连 ' + directCount + ' · 中继 ' + relayedCount + '）' ],
			[ 'HNAT 旁路表', E('span', {}, [
				badge(data.hnat_bypass ? '已检测到' : '未检测到', data.hnat_bypass ? 'good' : 'warn'),
				text(lanActive ? '  局域网子网已放行' : '  局域网子网未放行')
			]) ],
			[ 'EasyTier 版本与模式', version + '  ·  ' + modeLabel(cfg.mode) ]
		]));
		freshness.textContent = '状态更新于 ' + new Date().toLocaleTimeString();
	}

	function setBusy(busy) {
		buttons.forEach(function(btn) {
			btn.disabled = readonly || busy;
		});
	}

	function stale() {
		freshness.textContent = '状态刷新失败，当前显示上次采样数据';
	}

	return { el: el, update: update, setBusy: setBusy, stale: stale };
}

// 节点与路由标签页内容：原生 table 实时展示对等节点与虚拟路由表。
function createTopology() {
	var peersHost = E('div', { 'class': 'et-scroll' });
	var routesHost = E('div', { 'class': 'et-scroll' });

	var el = E('div', {}, [
		E('div', { 'class': 'et-subhead' }, [ text('在线对等节点') ]),
		peersHost,
		E('div', { 'class': 'et-subhead' }, [ text('虚拟路由与子网代理') ]),
		routesHost
	]);

	function update(data) {
		var peers = splitPeers(data).remote;
		var routes = Array.isArray(data.routes) ? data.routes.filter(Boolean) : [];

		peersHost.replaceChildren(nativeTable(
			[ '主机名', '虚拟 IP', '连接方式', 'NAT 类型', '延迟', '丢包率', '接收流量', '发送流量' ],
			peers.map(function(p) {
				return [
					p.hostname,
					p.ipv4 || p.cidr,
					connection(p),
					nat(p.nat_type),
					latency(p.lat_ms),
					loss(p.loss_rate),
					bytes(p.rx_bytes),
					bytes(p.tx_bytes)
				];
			}),
			'暂无在线对等节点'
		));

		routesHost.replaceChildren(nativeTable(
			[ '目标虚拟 IP', '主机名', '代理子网', '下一跳', '下一跳 IP', '跳数', '路径延迟' ],
			routes.map(function(r) {
				var rawCidrs = Array.isArray(r.proxy_cidrs) ? r.proxy_cidrs : String(r.proxy_cidrs || '').split(',');
				var cidrs = rawCidrs.map(function(s) { return String(s).trim(); }).filter(function(s) { return s && s !== '-'; });
				var hop = /^local$/i.test(r.next_hop_hostname) ? '本机' : r.next_hop_hostname;
				return [
					r.ipv4 || r.cidr,
					r.hostname,
					cidrs.join('、'),
					hop,
					r.next_hop_ipv4,
					r.path_len,
					latency(r.path_latency)
				];
			}),
			'暂无虚拟路由或代理子网'
		));
	}

	return { el: el, update: update };
}

// 接口与日志标签页内容：虚拟网卡指标、防火墙/HNAT 清单与脱敏运行日志。
function createDiagnostics() {
	var ifaceHost = E('div', { 'class': 'et-scroll' });
	var checksHost = E('div', { 'class': 'et-scroll' });
	var logFeedback = E('span', { 'class': 'et-freshness', 'role': 'status' }, [ text('切换到此页签时自动读取日志') ]);
	var logPre = E('pre', { 'class': 'et-log', 'tabindex': '0', 'aria-label': '运行日志' }, [ text('暂无运行日志') ]);
	var meter = createTrafficMeter();

	var active = false;
	var seq = 0;
	var follow = true;

	logPre.addEventListener('scroll', function() {
		follow = logPre.scrollHeight - logPre.scrollTop - logPre.clientHeight < 16;
	});

	var reloadBtn = E('button', {
		'type': 'button',
		'class': 'cbi-button cbi-button-action',
		'click': function() { refreshLogs(true); }
	}, [ text('刷新日志') ]);

	function refreshLogs(force) {
		if ((!active && !force) || reloadBtn.disabled)
			return Promise.resolve();
		var req = ++seq;
		reloadBtn.disabled = true;
		logFeedback.textContent = '正在读取日志…';
		return api.logs().then(function(lines) {
			if (req !== seq) return;
			var content = lines.join('\n') || '暂无运行日志';
			if (logPre.textContent !== content) {
				var prevTop = logPre.scrollTop;
				logPre.textContent = content;
				logPre.scrollTop = follow ? logPre.scrollHeight : prevTop;
			}
			logFeedback.textContent = '日志更新于 ' + new Date().toLocaleTimeString();
		}, function(err) {
			if (req === seq)
				logFeedback.textContent = err.message;
		}).finally(function() {
			if (req === seq)
				reloadBtn.disabled = false;
		});
	}

	function pollLogs() {
		if (!el.isConnected) {
			setLogsActive(false);
			return Promise.resolve();
		}
		return refreshLogs(false);
	}

	function setLogsActive(visible) {
		if (visible === active) return;
		active = visible;
		if (visible) {
			refreshLogs(false);
			poll.add(pollLogs, 3);
		}
		else {
			seq++;
			poll.remove(pollLogs);
			reloadBtn.disabled = false;
		}
	}

	var el = E('div', {}, [
		E('div', { 'class': 'et-subhead' }, [ text('虚拟网卡实时状态') ]),
		ifaceHost,
		E('div', { 'class': 'et-subhead' }, [ text('HNAT 旁路与防火墙检查') ]),
		checksHost,
		E('div', { 'class': 'et-toolbar' }, [
			E('div', { 'class': 'et-subhead', 'style': 'margin: 0;' }, [ text('运行日志（已自动脱敏敏感凭据）') ]),
			E('div', { 'class': 'et-toolbar-actions' }, [ logFeedback, reloadBtn ])
		]),
		logPre
	]);

	function update(data) {
		var iface = data.iface || {};
		var cfg = data.config || {};
		var ac = data.access_control || {};
		var devName = iface.name || cfg.dev_name || 'easytier0';
		var linkText = !iface.present ? '未检测到' : iface.up ? '已连接' : '未启用';
		var linkTone = !iface.present ? 'neutral' : iface.up ? 'good' : 'warn';
		var traffic = meter(iface);

		ifaceHost.replaceChildren(nativeTable(
			[ '虚拟网卡', '链路状态', '接口 IPv4', 'MTU', '接收速率（累计）', '发送速率（累计）' ],
			[ [
				devName,
				badge(linkText, linkTone),
				iface.ipv4 || '—',
				iface.mtu ? String(iface.mtu) : '—',
				traffic.rxRate + '（' + traffic.rxTotal + '）',
				traffic.txRate + '（' + traffic.txTotal + '）'
			] ],
			'暂无接口数据'
		));

		var checkRows = [
			[ 'HNAT 旁路表（inet tunnel_hnat_bypass）', badge(data.hnat_bypass ? '已检测到' : '未检测到', data.hnat_bypass ? 'good' : 'warn') ],
			[ 'EasyTier 防火墙区域（easytier_ui）', badge(ac.zone_active ? '已生效' : '未生效', ac.zone_active ? 'good' : 'warn') ]
		];
		ACCESS_KEYS.forEach(function(fullKey) {
			var shortKey = fullKey.replace(/^ac_/, '');
			var enabled = !!ac[shortKey];
			var statusText = !enabled ? '已关闭' : !ac.zone_active ? '未生效' : (shortKey === 'masq' ? '已启用' : '已放行');
			var tone = !enabled ? 'neutral' : (ac.zone_active ? 'good' : 'warn');
			checkRows.push([ api.labels[fullKey], badge(statusText, tone) ]);
		});

		checksHost.replaceChildren(nativeTable([ '检查项目', '当前状态' ], checkRows, '暂无检查项'));
	}

	return { el: el, update: update, setLogsActive: setLogsActive };
}

return baseclass.extend({
	text: text,
	badge: badge,
	createSummary: createSummary,
	createTopology: createTopology,
	createDiagnostics: createDiagnostics
});
