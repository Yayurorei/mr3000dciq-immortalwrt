'use strict';
'require baseclass';

var publicPeer = 'tcp://public.easytier.top:11010';

// 节点名、日志和校验结果可能来自外部，统一通过文本节点显示。
function text(value) {
	return document.createTextNode(value == null || value === '' ? '—' : String(value));
}

function button(label, click, style) {
	return E('button', {
		'type': 'button', 'class': 'cbi-button et-button ' + (style || ''), 'click': click
	}, [ text(label) ]);
}

function badge(label, tone) {
	return E('span', { 'class': 'et-badge et-' + (tone || 'neutral') }, [ text(label) ]);
}

function kpi(label, value, detail) {
	return E('div', { 'class': 'et-stat' }, [
		E('span', { 'class': 'et-muted' }, [ text(label) ]),
		E('strong', {}, [ value instanceof Node ? value : text(value) ]),
		E('span', { 'class': 'et-muted' }, [ text(detail) ])
	]);
}

function toggle(label, checked, hint) {
	var input = E('input', { 'type': 'checkbox', 'role': 'switch' });
	input.checked = checked;
	var caption = E('span', {}, [ text(label) ]);
	if (hint) caption.appendChild(E('small', { 'class': 'et-muted' }, [ text(hint) ]));
	return {
		input: input,
		el: E('label', { 'class': 'et-toggle' }, [
			input, E('span', { 'class': 'et-track' }), caption
		])
	};
}

// 始终保留一行。批量填入先复用空行，既不覆盖手工填写的内容，也不重复添加。
function list(label, values, placeholder, shortcut) {
	var rows = E('div', { 'class': 'et-rows' });
	function append(value) {
		var input = E('input', { 'type': 'text', 'aria-label': label, 'placeholder': placeholder, 'spellcheck': 'false' });
		input.value = value;
		var remove = button('删除', function() {
			if (rows.childElementCount === 1) {
				input.value = '';
				input.focus();
			}
			else {
				var target = row.nextElementSibling || row.previousElementSibling;
				row.remove();
				target.querySelector('input').focus();
			}
		}, 'et-remove');
		var row = E('div', { 'class': 'et-row' }, [ input, remove ]);
		rows.appendChild(row);
		return input;
	}

	function inputs() { return Array.from(rows.querySelectorAll('input')); }

	if (Array.isArray(values) && values.length) values.forEach(append);
	else append('');

	var actions = E('div', { 'class': 'et-actions' }, [
		button('＋ 添加', function() { append('').focus(); })
	]);
	if (shortcut) actions.appendChild(button(shortcut.label, function() {
		var target;
		shortcut.values().forEach(function(value) {
			var fields = inputs();
			var input = fields.find(function(el) { return el.value.trim() === value; }) ||
				fields.find(function(el) { return !el.value.trim(); }) || append('');
			input.value = value;
			if (!target) target = input;
		});
		if (target) target.focus();
	}, 'et-link'));

	return {
		el: E('div', { 'class': 'et-list' }, [ rows, actions ]),
		read: function() {
			return inputs().map(function(el) { return el.value.trim(); }).filter(Boolean);
		}
	};
}

function numeric(value) {
	return value != null && String(value).trim() !== '' && Number.isFinite(Number(value)) && Number(value) >= 0;
}

// CLI 也会直接返回带单位的字符串，避免重复换算。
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
	return badge('未知');
}

var natNames = {
	unknown: '未知', openinternet: '开放网络', open: '开放网络', nopat: '无端口转换',
	fullcone: '完全锥形', restricted: '受限锥形', restrictedcone: '受限锥形',
	portrestricted: '端口受限锥形', portrestrictedcone: '端口受限锥形',
	symmetric: '对称型', symudpfirewall: '对称型 UDP 防火墙',
	symmetricudpfirewall: '对称型 UDP 防火墙', symmetriceasyinc: '对称型（端口递增）',
	symmetriceasydec: '对称型（端口递减）', blocked: '已阻断'
};

function nat(value) {
	var key = String(value || '').toLowerCase().replace(/[\s_-]/g, '').replace(/nat$/, '');
	return Object.prototype.hasOwnProperty.call(natNames, key) ? natNames[key] : '未知';
}

function table(title, headers, rows, empty) {
	if (!rows.length) return E('div', { 'class': 'et-empty' }, [ text(empty) ]);
	return E('table', { 'class': 'table et-table', 'aria-label': title }, [
		E('thead', {}, [ E('tr', {}, headers.map(function(header) {
			return E('th', { 'scope': 'col' }, [ text(header) ]);
		})) ]),
		E('tbody', {}, rows.map(function(row) {
			return E('tr', {}, row.map(function(value) {
				return E('td', {}, [ value instanceof Node ? value : text(value) ]);
			}));
		}))
	]);
}

function peersTable(peers) {
	return table('在线对等节点', [ '主机名', '虚拟 IP', '连接方式', 'NAT 类型', '延迟', '丢包率', '接收流量', '发送流量' ],
		peers.map(function(p) {
			return [ p.hostname, p.ipv4 || p.cidr, connection(p), nat(p.nat_type),
				latency(p.lat_ms), loss(p.loss_rate), bytes(p.rx_bytes), bytes(p.tx_bytes) ];
		}), '暂无在线对等节点');
}

// 没有发布子网的节点也有虚拟路由，同一节点的多个网段在一行内展示。
function routesTable(routes) {
	return table('虚拟路由与子网代理', [ '目标虚拟 IP', '主机名', '代理子网', '下一跳', '下一跳 IP', '跳数', '路径延迟' ],
		routes.filter(Boolean).map(function(r) {
			var subnets = Array.isArray(r.proxy_cidrs) ? r.proxy_cidrs : String(r.proxy_cidrs || '').split(',');
			var cidrs = subnets.map(function(s) { return String(s).trim(); }).filter(function(s) { return s && s !== '-'; });
			var hop = /^local$/i.test(r.next_hop_hostname) ? '本机' : r.next_hop_hostname;
			return [ r.ipv4 || r.cidr, r.hostname, cidrs.join('、'), hop, r.next_hop_ipv4, r.path_len, latency(r.path_latency) ];
		}), '暂无虚拟路由或代理子网');
}

// 只比较同一网卡相邻两次的计数，重建网卡或计数回退时重新采样。
function trafficMeter() {
	var last;
	return function(iface) {
		var now = performance.now();
		function rate(key) {
			if (!last || !iface.present || last.name !== iface.name || now <= last.time ||
				!numeric(iface[key]) || !numeric(last[key]) || +iface[key] < +last[key])
				return '等待采样';
			return bytes((iface[key] - last[key]) * 1000 / (now - last.time)) + '/秒';
		}
		var stats = [
			kpi('接收速率', rate('rx_bytes'), '累计接收 ' + (iface.present ? bytes(iface.rx_bytes) || '—' : '—')),
			kpi('发送速率', rate('tx_bytes'), '累计发送 ' + (iface.present ? bytes(iface.tx_bytes) || '—' : '—'))
		];
		last = iface.present ? { name: iface.name, time: now, rx_bytes: iface.rx_bytes, tx_bytes: iface.tx_bytes } : null;
		return stats;
	};
}

return baseclass.extend({
	text: text, button: button, badge: badge, kpi: kpi, toggle: toggle, list: list, publicPeer: publicPeer,
	direct: direct, relayed: relayed, peersTable: peersTable, routesTable: routesTable, trafficMeter: trafficMeter
});
