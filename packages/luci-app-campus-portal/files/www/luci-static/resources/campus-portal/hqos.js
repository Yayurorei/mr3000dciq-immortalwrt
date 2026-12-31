'use strict';
'require baseclass';
'require campus-portal.components as UI';
'require campus-portal.copy as Copy';

/* 硬件分层流控（HQoS）组件：跟踪独立草稿脏状态，统一并入 LuCI 底部保存动作栏。 */

// 与固件的四级默认值同序。只恢复表内参数，保留用户的带宽和名单。
var columns = [
	['min_up', '保底上行 %', 0, 100], ['min_down', '保底下行 %', 0, 100],
	['max_up', '封顶上行 %', 1, 100], ['max_down', '封顶下行 %', 1, 100],
	['weight', '权重 1–15', 1, 15], ['resv', '预留描述符 1–4', 1, 4]
];
var tiers = [
	['L1', '游戏 / DNS / ICMP / 内穿控制', [15, 15, 100, 100, 15, 2]],
	['L2', '网页 / 1080p 视频（80、443）', [25, 35, 100, 100, 10, 4]],
	['L3', '常规默认', [0, 0, 90, 90, 4, 4]],
	['L4', 'BT / P2P / 下载机', [0, 0, 80, 80, 1, 4]]
];

function validAddress(value) {
	var parts = value.split('/'), ip = parts[0], v6 = ip.indexOf(':') !== -1;
	if (parts.length > 2 || (parts.length === 2 &&
		(!/^(0|[1-9]\d{0,2})$/.test(parts[1]) || Number(parts[1]) > (v6 ? 128 : 32)))) return false;
	if (!v6) return ip.split('.').length === 4 && ip.split('.').every(function(n) {
		return /^(0|[1-9]\d{0,2})$/.test(n) && Number(n) <= 255;
	});
	if (!/^[a-f0-9:.]+$/i.test(ip)) return false;
	// 交给浏览器解析 IPv6 压缩与尾部点分地址，仅做语法检查，不发网络请求。
	try { return !!new URL('http://[' + ip + ']/').hostname; }
	catch (err) { return false; }
}

// 三个列表共享添加、回车和删除交互。地址列表支持局域网在线 IP 下拉框 + 手动输入兜底。
function chips(main, key, readonly, useDropdown, onEdit) {
	var ports = key === 'game_port';
	var values = main[key] = UI.array(main[key]).map(String);
	var list = E('div', { 'class': 'cp-chips' });
	var error = E('div', { 'class': 'cp-field-error', role: 'alert' });
	var input = UI.textInput('', { 'class': 'cp-mono', disabled: readonly ? '' : null,
		placeholder: ports ? '单个 UDP 端口，例如 27015' : 'IPv4、IPv6 或 CIDR 网段' });
	var select = null;
	if (useDropdown) {
		select = UI.select('', [['', '请选择局域网设备 IP'], ['__custom__', '手动输入 IP / 网段…']], {
			disabled: readonly ? '' : null
		});
		input.hidden = true;
		select.addEventListener('change', function() {
			error.textContent = '';
			var custom = select.value === '__custom__';
			input.hidden = !custom;
			if (custom) input.focus();
			else if (select.value && onEdit) onEdit();
		});
	}
	input.addEventListener('input', function() {
		error.textContent = '';
		if (input.value.trim() && onEdit) onEdit();
	});
	function setHosts(hosts) {
		if (!select) return;
		var prev = select.value;
		var items = UI.array(hosts);
		var opts = [['', items.length ? '请选择局域网设备 IP' : '暂无在线设备，可选择手动输入']];
		items.forEach(function(h) {
			if (!h || !h.ip) return;
			var label = h.ip;
			if (h.name) label += ' · ' + h.name;
			else if (h.mac) label += ' (' + h.mac + ')';
			opts.push([h.ip, label]);
		});
		opts.push(['__custom__', '手动输入 IP / 网段…']);
		select.replaceChildren.apply(select, opts.map(function(c) {
			return E('option', { value: c[0] }, c[1]);
		}));
		var keep = opts.some(function(c) { return c[0] === prev; });
		select.value = keep ? prev : '';
		input.hidden = select.value !== '__custom__';
	}
	function paint() {
		list.replaceChildren();
		values.forEach(function(value, i) {
			var remove = E('button', {
				type: 'button',
				'class': 'cp-chip-x',
				'aria-label': '移除 ' + value,
				disabled: readonly ? '' : null,
				click: function() {
					values.splice(i, 1);
					paint();
					if (onEdit) onEdit();
				}
			}, '×');
			list.appendChild(E('span', { 'class': 'cp-chip cp-mono' }, [document.createTextNode(value), remove]));
		});
	}
	function pendingValue() {
		if (select && select.value !== '__custom__') return select.value.trim();
		return input.value.trim();
	}
	function add() {
		var v = pendingValue();
		error.textContent = '';
		if (!v) return true;
		if (ports ? !/^[1-9]\d{0,4}$/.test(v) || Number(v) > 65535 : !validAddress(v)) {
			error.textContent = Copy.error('invalid_hqos_' + key);
			return false;
		}
		if (values.indexOf(v) < 0) {
			values.push(v);
			if (onEdit) onEdit();
		}
		if (select && select.value !== '__custom__') {
			select.value = '';
		} else {
			input.value = '';
		}
		paint();
		return true;
	}
	input.addEventListener('keydown', function(ev) {
		if (ev.key === 'Enter') { ev.preventDefault(); add(); }
	});
	paint();
	var addBtn = UI.btn('添加', add, 'cbi-button-action cp-btn-sm', { disabled: readonly ? '' : null });
	var controls = select ? [select, input, addBtn] : [input, addBtn];
	return {
		add: add,
		setHosts: setHosts,
		hasPending: function() { return !!pendingValue(); },
		el: [list, E('div', { 'class': 'cp-field-inline' }, controls), error]
	};
}

function mbps(kbps) {
	return (Number(kbps) / 1000) + ' Mbps';
}

// qdma_txq 读后清零。每份响应只累加一次，区分 L1 异常丢包与 L2–L4 正常整形丢包。
function counters(strip, rows) {
	var totals = {};
	var ids = [1, 2, 3, 4, 32, 33, 34, 35];
	var colTitles = ['队列', '方向', '调度器', '保底', '封顶', '包数', '字节', '丢包'];
	function state(label, enabled) {
		return UI.pill(label + (enabled == null ? ' 未知' : enabled ? ' 已启用' : ' 已关闭'), enabled ? 'ok' : 'muted');
	}
	function ceiling(sch) {
		return sch && Number(sch.en) === 1 && sch.max_kbps != null ? mbps(sch.max_kbps) : '—';
	}
	function render(runtime, fallback) {
		var r = runtime || {}, byId = {}, l1Drops = 0, otherDrops = 0, otherPackets = 0;
		UI.array(r.queues).forEach(function(q) {
			var id = Number(q.qid);
			if (ids.indexOf(id) < 0 || byId[id]) return;
			byId[id] = q;
			var total = totals[id] || (totals[id] = { packets: 0, bytes: 0, drops: 0 });
			Object.keys(total).forEach(function(k) { total[k] += Number(q[k]) || 0; });
		});
		Object.keys(totals).forEach(function(key) {
			var id = Number(key), t = totals[key];
			if (id === 1 || id === 32) {
				l1Drops += t.drops;
			} else {
				otherDrops += t.drops;
				otherPackets += t.packets + t.drops;
			}
		});
		var hook = r.hook_toggle;
		var enabled = hook === 'enabled' || hook === true || hook === 1 ? true :
			hook === 'disabled' || hook === false || hook === 0 ? false : fallback.enabled;
		var count = Object.keys(byId).length;
		var otherPct = otherPackets > 0 ? Math.round(otherDrops * 1000 / otherPackets) / 10 : 0;
		var highRatio = otherDrops >= 200 && otherPct >= 15;
		strip.replaceChildren(
			state('HNAT', enabled), state('流控', runtime ? r.active : fallback.hqos_enabled),
			UI.tag('整形上限 ↓' + ceiling(r.sch_down) + ' / ↑' + ceiling(r.sch_up), 'accent'),
			UI.tag('L1 游戏/高优丢包 ' + (count ? l1Drops : '—'), l1Drops ? 'err' : 'ok'),
			UI.tag('L2–L4 整形丢包 ' + (count ? otherDrops : '—'), highRatio ? 'warn' : 'muted')
		);
		if (l1Drops) {
			strip.appendChild(E('strong', { 'class': 'cp-field-error' }, '高优先级 L1 出现丢包，请检查总带宽是否偏低或提高 L1 保底。'));
		} else if (highRatio) {
			strip.appendChild(E('strong', { 'class': 'cp-drop-alert' }, 'L2–L4 整形丢包占比偏高（' + otherPct + '%），若非满载测速请核对总带宽设置。'));
		} else if (otherDrops) {
			strip.appendChild(E('span', { 'class': 'cp-muted' }, 'L2–L4 丢包属满载硬件整形限流（保护游戏与视频流畅）的正常现象。'));
		}
		if (count < ids.length) strip.appendChild(E('span', { 'class': 'cp-muted' },
			count ? '部分队列不可用，统计仅含已读取队列。' : '队列统计不可用，请检查固件是否支持 status-json。'));
		rows.replaceChildren();
		ids.forEach(function(id, i) {
			var q = byId[id], t = totals[id];
			var fields = ['q' + id, (i < 4 ? '上行 L' : '下行 L') + (i % 4 + 1)];
			fields = fields.concat(q ? [q.sch, mbps(q.min_kbps), mbps(q.max_kbps), t.packets, t.bytes, t.drops] :
				['—', '—', '—', '—', '—', '—']);
			var warnRow = q && ((id === 1 || id === 32) ? t.drops > 0 : false);
			rows.appendChild(E('tr', { 'class': 'tr' + (warnRow ? ' is-row-warn' : '') },
				fields.map(function(v, ci) { return E('td', { 'class': 'td cp-num', 'data-title': colTitles[ci] }, String(v)); })));
		});
	}
	render.reset = function() {
		totals = {};
	};
	return render;
}

function editor(cfg, options, onEdit) {
	var main = cfg.main, disabled = options.readonly ? '' : null;
	var preview = E('div', { 'class': 'cbi-value-description', 'aria-live': 'polite' });
	var budget = E('div', { 'aria-live': 'polite' });
	var fields = [], inputs = [];
	function number(value, label, min, max, changed) {
		var el = UI.textInput(value, { type: 'number', required: '', min: min, max: max,
			step: 1, disabled: disabled, 'aria-label': label });
		el.addEventListener('input', function() {
			changed();
			if (onEdit) onEdit();
		});
		inputs.push(el);
		return el;
	}
	var down = number(main.download, '总下行带宽', 1, 1000, update);
	var up = number(main.upload, '总上行带宽', 1, 1000, update);
	var headroom = number(100 - (main.percent == null ? 92 : main.percent), '预留余量', 0, 50, update);

	// 暂存本页未提交的出口容量草稿，避免在其他标签页触发视图刷新时被覆盖。
	var capDraft = {};
	var capRows = [], capBox = E('div', { 'class': 'cp-hqos-caps' });
	function buildOutletCaps() {
		capRows = [];
		var list = UI.array(options.outlets());
		if (!list.length) {
			capBox.replaceChildren(E('div', { 'class': 'cp-muted' }, '暂无出口，请在「出口与账号」中配置。'));
			return;
		}
		var nodes = list.map(function(o, idx) {
			var draft = o.id && capDraft[o.id];
			var dlVal = draft ? draft.download_mbps : (o.download_mbps || 50);
			var ulVal = draft ? draft.upload_mbps : (o.upload_mbps || 80);
			var dlIn = UI.textInput(dlVal, {
				type: 'number', required: '', min: 1, max: 10000, step: 1,
				disabled: disabled, 'aria-label': '下行容量 ' + (o.id || idx)
			});
			var ulIn = UI.textInput(ulVal, {
				type: 'number', required: '', min: 1, max: 10000, step: 1,
				disabled: disabled, 'aria-label': '上行容量 ' + (o.id || idx)
			});
			var onCapInput = function() {
				if (o.id) {
					capDraft[o.id] = { download_mbps: dlIn.value, upload_mbps: ulIn.value };
				}
				if (onEdit) onEdit();
			};
			dlIn.addEventListener('input', onCapInput);
			ulIn.addEventListener('input', onCapInput);
			capRows.push({ outlet: o, dl: dlIn, ul: ulIn });
			var label = options.outletLabel ? options.outletLabel(o, idx) : (o.id || ('出口 ' + (idx + 1)));
			return E('div', { 'class': 'cp-hqos-cap-row' }, [
				E('span', { 'class': 'cp-hqos-cap-name' }, [
					label,
					o.enabled === '1' ? '' : E('span', { 'class': 'cp-muted' }, '（已停用）')
				]),
				E('span', { 'class': 'cp-hqos-cap-pair' }, [E('span', { 'class': 'cp-muted' }, '下行'), dlIn, E('span', { 'class': 'cp-muted' }, 'M')]),
				E('span', { 'class': 'cp-hqos-cap-pair' }, [E('span', { 'class': 'cp-muted' }, '上行'), ulIn, E('span', { 'class': 'cp-muted' }, 'M')])
			]);
		});
		capBox.replaceChildren.apply(capBox, nodes);
	}
	buildOutletCaps();

	function update() {
		main.download = Number(down.value);
		main.upload = Number(up.value);
		main.percent = 100 - Number(headroom.value);
		if (!down.validity.valid || !up.validity.valid || !headroom.validity.valid) {
			preview.textContent = Copy.error(!headroom.validity.valid ? 'invalid_hqos_percent' : 'invalid_hqos_bandwidth');
			return;
		}
		preview.textContent = '预留 ' + headroom.value + '% 余量 → 硬件整形上限：↓' +
			mbps(main.download * main.percent * 10) + ' / ↑' + mbps(main.upload * main.percent * 10) +
			'（将排队留在路由器芯片内，防止全速下载挤卡上网与 1080p 视频）';
	}

	var sum = UI.btn('按各出口容量汇总', function() {
		var dl = 0, ul = 0;
		capRows.forEach(function(item) {
			if (item.outlet.enabled !== '1') return;
			dl += Number(item.dl.value) || 0;
			ul += Number(item.ul.value) || 0;
		});
		if (dl > 0) down.value = Math.min(1000, dl);
		if (ul > 0) up.value = Math.min(1000, ul);
		update();
		if (onEdit) onEdit();
	}, 'cbi-button-action cp-btn-sm', { disabled: disabled });

	var bypass = chips(main, 'bypass_ip', options.readonly, true, onEdit);
	var low = chips(main, 'low_ip', options.readonly, true, onEdit);
	var game = chips(main, 'game_port', options.readonly, false, onEdit);

	function checkBudget() {
		var us = 0, ds = 0, invalid = false;
		fields.forEach(function(row, i) {
			var t = cfg['l' + (i + 1)];
			columns.forEach(function(col, j) {
				t[col[0]] = Number(row[j].value);
				if (!row[j].validity.valid) invalid = true;
			});
			us += t.min_up;
			ds += t.min_down;
			if (t.min_up > t.max_up || t.min_down > t.max_down) invalid = true;
		});
		var ok = !invalid && us <= 100 && ds <= 100;
		budget.className = ok ? 'cp-muted' : 'cp-field-error';
		budget.textContent = '四级保底合计 ↑' + us + '% / ↓' + ds + '%（各方向 ≤ 100%）' +
			(ok ? '' : ' ' + Copy.error(invalid ? 'invalid_hqos_tier' : 'invalid_hqos_sum'));
		return ok;
	}

	var body = E('tbody', {}, tiers.map(function(tier, i) {
		var row = columns.map(function(col) {
			return number(cfg['l' + (i + 1)][col[0]], tier[0] + ' ' + col[1], col[2], col[3], checkBudget);
		});
		fields.push(row);
		return E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td', 'data-title': '流量分级' }, [E('strong', {}, tier[0]), E('div', { 'class': 'cp-muted' }, tier[1])])
		].concat(row.map(function(el, j) {
			return E('td', { 'class': 'td', 'data-title': columns[j][1] }, [el]);
		})));
	}));

	var restore = UI.btn('恢复四级默认', function() {
		fields.forEach(function(row, i) {
			row.forEach(function(el, j) { el.value = tiers[i][2][j]; });
		});
		checkBudget();
		if (onEdit) onEdit();
	}, 'cbi-button-neutral cp-btn-sm', { disabled: disabled });

	var advanced = UI.fold('高级设置 · 四级带宽与硬件队列', [
		UI.table(['流量分级'].concat(columns.map(function(c) { return c[1]; })), body),
		E('div', { 'class': 'cp-hqos-line cp-mt-sm' }, [budget, restore]),
		UI.field('下载机强制低优', low.el, '列表中的设备或网段强制进入 L4，白名单优先。'),
		UI.field('自定义游戏 UDP 端口', game.el, '匹配的 UDP 流量优先进入 L1，下载机规则优先。'),
		E('div', { 'class': 'cp-subhead' }, [
			E('strong', {}, '硬件 QDMA 队列明细'),
			E('div', { 'class': 'cp-muted' }, '计数器读取后清零。包数、字节和丢包为本页各次读取的合计。')
		]),
		UI.table(['队列', '方向', '调度器', '保底', '封顶', '包数', '字节', '丢包'], options.rows)
	], false);

	update();
	checkBudget();

	// 供底部 LuCI 标准保存栏统一校验与收集流控提交载荷。
	function validate(onInvalid) {
		var reveal = function(openAdv) {
			if (openAdv) advanced.open = true;
			if (typeof onInvalid === 'function') onInvalid();
		};
		if (!bypass.add()) { reveal(false); return { ok: false }; }
		if (!low.add() || !game.add() || !checkBudget()) { reveal(true); return { ok: false }; }
		update();
		var bad = inputs.find(function(el) { return !el.validity.valid; });
		if (bad) {
			reveal(advanced.contains(bad));
			bad.reportValidity();
			return { ok: false };
		}
		var caps = {};
		for (var i = 0; i < capRows.length; i++) {
			var item = capRows[i];
			if (!item.dl.validity.valid) { reveal(false); item.dl.reportValidity(); return { ok: false }; }
			if (!item.ul.validity.valid) { reveal(false); item.ul.reportValidity(); return { ok: false }; }
			if (item.outlet && item.outlet.id) {
				caps[item.outlet.id] = {
					download_mbps: Number(item.dl.value),
					upload_mbps: Number(item.ul.value)
				};
			}
		}
		var payload = Object.assign({}, cfg);
		if (Object.keys(caps).length) payload.outlet_capacities = caps;
		return { ok: true, payload: payload, capacities: caps };
	}

	return {
		el: E('div', { 'class': 'cp-hqos-editor' }, [
			UI.field('启用流控', UI.toggle(main.enabled === '1', function(on) {
				main.enabled = on ? '1' : '0';
				if (onEdit) onEdit();
			}, '启用硬件分层 HQoS', options.readonly)),
			UI.field('各出口上下行容量', capBox, '用于总览带宽占比显示，也可一键汇总到下方总带宽。'),
			UI.field('总下行带宽（Mbps）', E('div', { 'class': 'cp-hqos-line' }, [down, sum])),
			UI.field('总上行带宽（Mbps）', up),
			UI.field('预留余量（%）', [headroom, preview]),
			UI.field('不限速白名单', bypass.el, '白名单设备直接走硬件 HNAT 不限速通道，不参与流控限速。'),
			advanced,
			E('div', { 'class': 'cbi-value-description cp-hqos-hint' }, '修改后请使用页面底部的「保存并应用」或「保存」统一生效；仅改动流控与出口容量时不会触发无线重载。')
		]),
		setHosts: function(hosts) {
			bypass.setHosts(hosts);
			low.setHosts(hosts);
		},
		syncOutlets: buildOutletCaps,
		clearCapDraft: function() { capDraft = {}; },
		hasPending: function() { return bypass.hasPending() || low.hasPending() || game.hasPending(); },
		validate: validate
	};
}

return baseclass.extend({
	create: function(options) {
		var strip = E('div', { 'class': 'cp-hqos-line cp-hqos-strip' });
		var form = E('div', {}, '正在读取流控配置…');
		var notice = E('div', { role: 'status', 'class': 'cp-hqos-notice' });
		var rows = E('tbody'), render = counters(strip, rows);
		var saving = false, reading = null, ready = false, viewRef = null;
		var dirty = false, editSeq = 0;

		function notifyDirty() {
			if (typeof options.onDirtyChange === 'function') {
				options.onDirtyChange(isDirty());
			}
		}
		function markEdited() {
			editSeq++;
			if (!dirty) dirty = true;
			notifyDirty();
		}
		function isDirty() {
			return !!(ready && (dirty || (viewRef && viewRef.hasPending())));
		}
		function message(text, error) {
			notice.className = 'cp-hqos-notice ' + (error ? 'cp-field-error' : 'cp-muted');
			notice.textContent = text;
		}
		function unavailable() {
			ready = false;
			viewRef = null;
			dirty = false;
			notifyDirty();
			form.replaceChildren();
			strip.replaceChildren();
			message('未安装 mtk-hqos-tier，无法配置硬件流控。', false);
		}
		// 状态请求串行化，避免并发读取清零计数器或覆盖刚应用后的状态。
		function refresh() {
			if (saving || reading) return reading;
			reading = options.status().then(function(res) {
				if (!res.installed) return unavailable();
				if (!ready) {
					viewRef = editor(res.config, Object.assign({ rows: rows }, options), markEdited);
					form.replaceChildren(viewRef.el);
					ready = true;
					message('', false);
				}
				if (viewRef && viewRef.setHosts) viewRef.setHosts(res.hosts);
				render(res.runtime, options.hardware());
			}).catch(function(err) {
				strip.textContent = '队列状态暂不可用，请稍后刷新。';
				if (!ready) form.textContent = err.message;
			}).finally(function() { reading = null; });
			return reading;
		}
		function validate(onInvalid) {
			if (!ready || !viewRef) return { ok: false };
			return viewRef.validate(onInvalid);
		}
		// 由底部标准保存栏调用：提交冻结快照并同步出口容量，完成后仅在未发生新编辑时清除脏标记。
		function apply(opts) {
			if (saving || options.readonly || !ready || !viewRef) return Promise.resolve(false);
			var payload = opts && opts.payload;
			if (!payload) {
				var checked = validate(opts && opts.onInvalid);
				if (!checked.ok) return Promise.resolve(false);
				payload = checked.payload;
			}
			saving = true;
			var startSeq = editSeq;
			message('正在应用流控设置…', false);
			var snapshot = JSON.parse(JSON.stringify(payload));
			if (opts && opts.skipCapacities) delete snapshot.outlet_capacities;
			return Promise.resolve(reading).then(function() {
				if (!ready) return { installed: false };
				return options.save(snapshot);
			}).then(function(res) {
				if (!res.installed) {
					unavailable();
					return false;
				}
				if (res.outlet_capacities && options.onCapacitySaved) {
					options.onCapacitySaved(res.outlet_capacities);
				}
				if (editSeq === startSeq) {
					dirty = false;
					if (viewRef && viewRef.clearCapDraft) viewRef.clearCapDraft();
					notifyDirty();
				}
				message('已应用流控设置。', false);
				return true;
			}).catch(function(err) {
				message(err.message, true);
				throw err;
			}).finally(function() {
				saving = false;
				return refresh();
			});
		}
		// 响应底部「重置」动作：清空脏状态并重新拉取 hqos_status 恢复表单。
		function reset() {
			dirty = false;
			editSeq++;
			notifyDirty();
			if (!ready) return Promise.resolve();
			return Promise.resolve(reading).then(function() {
				ready = false;
				viewRef = null;
				return refresh();
			});
		}

		var pane = E('div', { 'class': 'cp-pane cp-hqos' }, [
			UI.card('硬件流控 (HQoS)', [strip, form, notice], [
				UI.btn('重置本页计数', function() { render.reset(); return refresh(); }, 'cbi-button-neutral cp-btn-sm'),
				UI.btn('刷新队列统计', refresh, 'cbi-button-action cp-btn-sm')
			])
		]);
		return {
			el: pane,
			refresh: refresh,
			isDirty: isDirty,
			validate: validate,
			apply: apply,
			reset: reset,
			syncOutlets: function() { if (viewRef && viewRef.syncOutlets) viewRef.syncOutlets(); }
		};
	}
});
