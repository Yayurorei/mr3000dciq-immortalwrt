'use strict';
'require baseclass';
'require ui';

/* EasyTier 通用视觉组件与中文格式化工具，复用校园网多拨交互规范。 */

var PUBLIC_PEER = 'tcp://public.easytier.top:11010';

var MODE_NAMES = {
	uci: '常规参数（UCI）',
	toml: '自定义 TOML 文件',
	server: '远程配置服务器'
};

var PROTOCOL_NAMES = {
	tcp: 'TCP',
	udp: 'UDP',
	ws: 'WebSocket (WS)',
	wss: '加密 WebSocket (WSS)',
	wg: 'WireGuard (WG)',
	quic: 'QUIC'
};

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

// 所有来自外部节点的文本统一使用文本节点，防止 HTML 注入。
function text(value) {
	return document.createTextNode(value == null || value === '' ? '—' : String(value));
}

function numeric(value) {
	return value != null && String(value).trim() !== '' && Number.isFinite(Number(value)) && Number(value) >= 0;
}

// easytier-cli 可能直接返回带单位字符串，非纯数字时原样展示。
function bytes(value) {
	if (!numeric(value)) return value === '-' ? '—' : (value == null || value === '' ? '—' : String(value));
	var units = [ 'B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB' ];
	var n = Number(value), i = 0;
	while (n >= 1024 && i < units.length - 1) {
		n /= 1024;
		i++;
	}
	return Number(n.toFixed(i ? 2 : 0)) + ' ' + units[i];
}

function latency(value) {
	if (!numeric(value)) return value === '-' ? '—' : (value == null || value === '' ? '—' : String(value));
	return Number(Number(value).toFixed(2)) + ' ms';
}

function loss(value) {
	if (!numeric(value)) return value === '-' ? '—' : (value == null || value === '' ? '—' : String(value));
	return Number((Number(value) * 100).toFixed(1)) + '%';
}

function direct(peer) {
	return /^p2p$/i.test(peer && peer.cost) || Number(peer && peer.cost) === 1;
}

function relayed(peer) {
	return /^relay/i.test(peer && peer.cost) || Number(peer && peer.cost) > 1;
}

function natLabel(value) {
	var key = String(value || '').toLowerCase().replace(/[\s_-]/g, '').replace(/nat$/, '');
	return Object.prototype.hasOwnProperty.call(NAT_NAMES, key) ? NAT_NAMES[key] : '未知';
}

function protocolLabel(value) {
	var key = String(value || '').toLowerCase().trim();
	if (!key) return '自动';
	return Object.prototype.hasOwnProperty.call(PROTOCOL_NAMES, key) ? PROTOCOL_NAMES[key] : key.toUpperCase();
}

function modeLabel(mode) {
	return MODE_NAMES[mode] || MODE_NAMES.uci;
}

// 拆分对等节点列表，剔除 CLI 输出中的本机条目，只统计远端在线节点。
function splitPeers(data) {
	var all = Array.isArray(data && data.peers) ? data.peers.filter(Boolean) : [];
	var local = all.find(function(p) { return /^local$/i.test(p.cost); }) || {};
	var remote = all.filter(function(p) { return !/^local$/i.test(p.cost); });
	return { local: local, remote: remote };
}

// 按同一网卡相邻两次有效计数差值计算实时速率，重建网卡或计数回退时重置采样。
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
			rxTotal: iface.present ? bytes(iface.rx_bytes) : '—',
			txTotal: iface.present ? bytes(iface.tx_bytes) : '—'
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

return baseclass.extend({
	publicPeer: PUBLIC_PEER,
	text: text,
	numeric: numeric,
	bytes: bytes,
	latency: latency,
	loss: loss,
	direct: direct,
	relayed: relayed,
	natLabel: natLabel,
	protocolLabel: protocolLabel,
	modeLabel: modeLabel,
	splitPeers: splitPeers,
	createTrafficMeter: createTrafficMeter,

	pill: function(label, tone) {
		return E('span', { 'class': 'et-pill is-' + (tone || 'muted') }, [ text(label) ]);
	},

	tag: function(label, tone) {
		return E('span', { 'class': 'et-tag' + (tone ? ' is-' + tone : '') }, [ text(label) ]);
	},

	connectionTag: function(peer) {
		if (direct(peer)) return this.tag('直连 P2P', 'ok');
		if (relayed(peer)) return this.tag('中继 Relay', 'accent');
		return this.tag('未知');
	},

	btn: function(label, onClick, variant, attrs) {
		var cls = 'et-btn' + (variant ? ' ' + variant : '');
		var a = Object.assign({ type: 'button', 'class': cls }, attrs || {});
		if (typeof onClick === 'function')
			a.click = ui.createHandlerFn(null, onClick);
		return E('button', a, [ text(label) ]);
	},

	toggle: function(checked, onChange, labelText, disabled) {
		var input = E('input', { type: 'checkbox', role: 'switch', disabled: disabled ? '' : null });
		input.checked = !!checked;
		if (typeof onChange === 'function') {
			input.addEventListener('change', function() { onChange(input.checked); });
		}
		var nodes = [ input, E('span', { 'class': 'et-switch-track' }) ];
		if (labelText) nodes.push(E('span', {}, [ text(labelText) ]));
		var el = E('label', { 'class': 'et-switch' + (disabled ? ' is-disabled' : '') }, nodes);
		el._input = input;
		el._setChecked = function(v) { input.checked = !!v; };
		el._setDisabled = function(off) {
			input.disabled = !!off;
			el.classList.toggle('is-disabled', !!off);
		};
		return el;
	},

	segmented: function(options, currentValue, onChange, allDisabled) {
		var wrap = E('div', { 'class': 'et-seg', role: 'radiogroup' });
		var buttons = [];

		function update(val) {
			buttons.forEach(function(item) {
				var active = String(item.value) === String(val);
				item.el.classList.toggle('is-active', active);
				item.el.setAttribute('aria-checked', active ? 'true' : 'false');
			});
		}

		options.forEach(function(opt) {
			var b = E('button', {
				type: 'button',
				'class': 'et-seg-btn',
				role: 'radio',
				disabled: (allDisabled || opt.disabled) ? '' : null,
				click: function() {
					if (b.disabled) return;
					update(opt.value);
					if (typeof onChange === 'function') onChange(opt.value);
				}
			}, [ text(opt.label) ]);
			buttons.push({ value: opt.value, el: b, baseDisabled: !!opt.disabled });
			wrap.appendChild(b);
		});

		update(currentValue);
		wrap._setValue = update;
		wrap._setDisabled = function(off) {
			buttons.forEach(function(item) {
				item.el.disabled = !!(off || item.baseDisabled);
			});
		};
		return wrap;
	},

	field: function(label, control, note) {
		var errNode = E('div', { 'class': 'et-field-error' });
		var children = (Array.isArray(control) ? control.slice() : [ control ]);
		children.push(errNode);
		if (note) children.push(E('div', { 'class': 'et-muted' }, [ text(note) ]));
		var row = E('div', { 'class': 'et-field' }, [
			E('div', { 'class': 'et-field-label' }, [ text(label) ]),
			E('div', { 'class': 'et-field-ctrl' }, children)
		]);
		row._error = errNode;
		return row;
	},

	textInput: function(value, attrs) {
		return E('input', Object.assign({
			type: 'text',
			autocomplete: 'off',
			spellcheck: 'false',
			value: value == null ? '' : String(value)
		}, attrs || {}));
	},

	select: function(value, choices, attrs) {
		return E('select', attrs || {}, choices.map(function(c) {
			return E('option', {
				value: c[0],
				selected: String(c[0]) === String(value) ? '' : null
			}, [ text(c[1]) ]);
		}));
	},

	// 动态多行列表编辑器：始终保留至少一行，批量快捷填入优先复用空行并自动去重。
	listEditor: function(label, values, placeholder, opts) {
		var self = this;
		var options = opts || {};
		var disabled = !!options.disabled;
		var onChange = typeof options.onChange === 'function' ? options.onChange : function() {};
		var rows = E('div', { 'class': 'et-list-rows' });

		function getInputs() {
			return Array.prototype.slice.call(rows.querySelectorAll('input'));
		}

		function appendRow(val) {
			var input = self.textInput(val || '', {
				'aria-label': label,
				placeholder: placeholder || '',
				disabled: disabled ? '' : null
			});
			input.addEventListener('input', function() { onChange(); });

			var rmBtn = self.btn('删除', function() {
				if (disabled) return;
				if (rows.childElementCount === 1) {
					if (input.value !== '') {
						input.value = '';
						onChange();
					}
					input.focus();
				}
				else {
					var target = row.nextElementSibling || row.previousElementSibling;
					row.remove();
					onChange();
					if (target) {
						var nextInput = target.querySelector('input');
						if (nextInput) nextInput.focus();
					}
				}
			}, 'is-sm is-danger', { disabled: disabled ? '' : null });

			var row = E('div', { 'class': 'et-list-row' }, [ input, rmBtn ]);
			rows.appendChild(row);
			return input;
		}

		function setValues(list) {
			rows.replaceChildren();
			var items = Array.isArray(list) ? list.filter(function(v) { return String(v || '').trim() !== ''; }) : [];
			if (items.length) items.forEach(appendRow);
			else appendRow('');
		}

		setValues(values);

		var addBtn = self.btn('＋ 添加', function() {
			if (disabled) return;
			appendRow('').focus();
		}, 'is-sm', { disabled: disabled ? '' : null });

		var actionNodes = [ addBtn ];
		var shortcutBtn = null;
		if (options.shortcut) {
			shortcutBtn = self.btn(options.shortcut.label, function() {
				if (disabled) return;
				var incoming = options.shortcut.values() || [];
				if (!incoming.length) {
					if (typeof options.shortcut.onEmpty === 'function') options.shortcut.onEmpty();
					return;
				}
				var added = [];
				var target = null;
				incoming.forEach(function(raw) {
					var val = String(raw || '').trim();
					if (!val) return;
					var inputs = getInputs();
					var exists = inputs.find(function(el) { return el.value.trim() === val; });
					if (exists) {
						if (!target) target = exists;
						return;
					}
					var slot = inputs.find(function(el) { return !el.value.trim(); }) || appendRow('');
					slot.value = val;
					added.push(val);
					if (!target) target = slot;
				});
				if (added.length) onChange();
				if (typeof options.shortcut.onDone === 'function') options.shortcut.onDone(added);
				if (target) target.focus();
			}, 'is-sm', { disabled: disabled ? '' : null });
			actionNodes.push(shortcutBtn);
		}

		var el = E('div', { 'class': 'et-list' }, [
			rows,
			E('div', { 'class': 'et-list-actions' }, actionNodes)
		]);

		return {
			el: el,
			read: function() {
				return getInputs().map(function(el) { return el.value.trim(); }).filter(Boolean);
			},
			setValues: setValues,
			focus: function() {
				var first = rows.querySelector('input');
				if (first) first.focus();
			},
			setDisabled: function(off) {
				disabled = !!off;
				Array.prototype.forEach.call(rows.querySelectorAll('input, button'), function(node) {
					node.disabled = disabled;
				});
				addBtn.disabled = disabled;
				if (shortcutBtn) shortcutBtn.disabled = disabled;
			}
		};
	},

	fold: function(title, bodyNodes, open) {
		var attrs = { 'class': 'et-fold' };
		if (open) attrs.open = '';
		return E('details', attrs, [
			E('summary', {}, [ text(title) ]),
			E('div', { 'class': 'et-fold-body' }, bodyNodes)
		]);
	},

	card: function(title, bodyNodes, headRight, flush) {
		var headChildren = [ E('h3', { 'class': 'et-card-title' }, [ text(title) ]) ];
		if (headRight) {
			headChildren.push(E('div', { 'class': 'et-row-actions' }, Array.isArray(headRight) ? headRight : [ headRight ]));
		}
		return E('section', { 'class': 'et-card' }, [
			E('div', { 'class': 'et-card-head' }, headChildren),
			E('div', { 'class': 'et-card-body' + (flush ? ' is-flush' : '') }, bodyNodes)
		]);
	},

	kpi: function(label, valueText, subText) {
		var valNode = E('div', { 'class': 'et-kpi-value et-num' }, [ text(valueText) ]);
		var subNode = E('div', { 'class': 'et-kpi-sub' }, [ text(subText || '') ]);
		var el = E('div', { 'class': 'et-kpi' }, [
			E('div', { 'class': 'et-kpi-label' }, [ text(label) ]),
			valNode,
			subNode
		]);
		return { el: el, value: valNode, sub: subNode };
	},

	table: function(headers, rows, emptyText) {
		if (!rows || !rows.length) {
			return E('div', { 'class': 'et-empty' }, [ text(emptyText || '暂无数据') ]);
		}
		return E('div', { 'class': 'et-table-wrap' }, [
			E('table', { 'class': 'et-table' }, [
				E('thead', {}, [
					E('tr', {}, headers.map(function(h) { return E('th', {}, [ text(h) ]); }))
				]),
				E('tbody', {}, rows.map(function(row) {
					return E('tr', {}, row.map(function(cell) {
						return E('td', {}, [ cell instanceof Node ? cell : text(cell) ]);
					}));
				}))
			])
		]);
	}
});
