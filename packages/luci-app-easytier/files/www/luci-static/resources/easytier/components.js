'use strict';
'require baseclass';

var publicPeer = 'tcp://public.easytier.top:11010';

// CLI 中的主机名、地址和流量等都来自外部，只创建文本节点。
function text(value) {
	return document.createTextNode(value == null || value === '' ? '—' : String(value));
}

function button(label, click, style) {
	return E('button', {
		'type': 'button', 'class': 'et-button ' + (style || ''), 'click': click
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

function toggle(label, checked) {
	var input = E('input', { 'type': 'checkbox', 'role': 'switch' });
	input.checked = checked;
	return {
		input: input,
		el: E('label', { 'class': 'et-toggle' }, [
			input, E('span', { 'class': 'et-track' }), text(label)
		])
	};
}

// 保留一行空输入，保存时过滤空白；快捷填入优先复用已有行。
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
	if (shortcut) actions.appendChild(button('填入公共节点', function() {
		var fields = inputs();
		var input = fields.find(function(el) { return el.value.trim() === publicPeer; }) ||
			fields.find(function(el) { return !el.value.trim(); }) || append('');
		input.value = publicPeer;
		input.focus();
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

function connection(peer) {
	var cost = peer.cost;
	if (direct(peer)) return badge('P2P', 'good');
	if (/^relay/i.test(cost) || Number(cost) > 1) return badge('Relay', 'accent');
	return badge(cost);
}

function table(title, headers, rows, empty) {
	if (!rows.length) return E('div', { 'class': 'et-empty' }, [ text(empty) ]);
	return E('table', { 'class': 'et-table', 'aria-label': title }, [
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
	return table('在线节点', [ '主机名', '虚拟 IP', '连接', '延迟', '丢包率', '接收', '发送', 'NAT 类型' ],
		peers.map(function(p) {
			return [ p.hostname, p.ipv4 || p.cidr, connection(p), latency(p.lat_ms),
				loss(p.loss_rate), bytes(p.rx_bytes), bytes(p.tx_bytes), p.nat_type ];
		}), '暂无在线对等节点');
}

function routesTable(routes) {
	var rows = [];
	routes.forEach(function(r) {
		if (!r) return;
		var subnets = Array.isArray(r.proxy_cidrs) ? r.proxy_cidrs : String(r.proxy_cidrs || '').split(',');
		subnets.forEach(function(subnet) {
			var cidr = String(subnet).trim();
			if (!cidr || cidr === '-') return;
			var hop = r.next_hop_hostname === 'Local' ? '本机' : r.next_hop_hostname;
			rows.push([ cidr, r.hostname, r.ipv4, hop, r.next_hop_ipv4, r.path_len, latency(r.path_latency) ]);
		});
	});
	return table('子网代理路由', [ '代理子网', '主机名', '虚拟 IP', '下一跳', '下一跳 IP', '跳数', '路径延迟' ],
		rows, '暂无子网代理路由');
}

return baseclass.extend({
	text: text, button: button, badge: badge, kpi: kpi, toggle: toggle, list: list,
	bytes: bytes, latency: latency, direct: direct, peersTable: peersTable, routesTable: routesTable
});
