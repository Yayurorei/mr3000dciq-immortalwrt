'use strict';
'require view';
'require rpc';
'require ui';
'require poll';
'require campus-portal.copy as Copy';
'require campus-portal.components as UI';
'require campus-portal.hqos as HQoS';

var version = '2.2.0-mt7981';
var api = {};
['status', 'config', 'diagnostics'].forEach(function(m) {
	api[m] = rpc.declare({ object: 'campus-portal', method: m, expect: {} });
});
api.plan = rpc.declare({ object: 'campus-portal', method: 'plan', params: ['config'], expect: {} });
api.stage = rpc.declare({ object: 'campus-portal', method: 'stage', params: ['config', 'prepare_wireless'], expect: {} });
api.relogin = rpc.declare({ object: 'campus-portal', method: 'relogin', params: ['outlet'], expect: {} });
api.scan = rpc.declare({ object: 'campus-portal', method: 'scan', params: ['radio'], expect: {} });
api.hqos_status = rpc.declare({ object: 'campus-portal', method: 'hqos_status', expect: {} });
api.hqos_save = rpc.declare({ object: 'campus-portal', method: 'hqos_save', params: ['config'], expect: {} });

function check(res) {
	if (!res || typeof res !== 'object' || !Object.keys(res).length)
		throw new Error('路由器未返回有效响应，请刷新页面后重试。');
	if (res.error || res.ok === false) {
		var code = res.error || 'internal_error';
		var err = new Error(Copy.error(code));
		err.code = code;
		throw err;
	}
	return res;
}

function notifyError(err) {
	var msg = (err && err.message) ? err.message : String(err);
	if (err && err.code && msg.indexOf(err.code) === -1) msg += ' (' + err.code + ')';
	ui.addNotification(null, E('p', {}, msg), 'danger');
}

function notifyOk(msg) {
	ui.addNotification(null, E('p', {}, msg), 'info');
}

function ensureStylesheet() {
	var v = version + '-hqos3';
	var href = L.resource('campus-portal/style.css') + '?v=' + v;
	if (document.querySelector('link[data-cp-style="' + v + '"]')) return;
	document.head.appendChild(E('link', {
		rel: 'stylesheet',
		href: href,
		'data-cp-style': v
	}));
}

function renderCategoryIcon(cat) {
	if (UI && typeof UI.categoryIcon === 'function') return UI.categoryIcon(cat);
	var ns = 'http://www.w3.org/2000/svg';
	var svg = document.createElementNS(ns, 'svg');
	svg.setAttribute('viewBox', '0 0 16 16');
	svg.setAttribute('width', '14');
	svg.setAttribute('height', '14');
	svg.setAttribute('fill', 'none');
	svg.setAttribute('stroke', 'currentColor');
	svg.setAttribute('stroke-width', '1.5');
	svg.setAttribute('stroke-linecap', 'round');
	svg.setAttribute('stroke-linejoin', 'round');
	var isMobile = cat === 'mobile';
	if (isMobile) {
		var r = document.createElementNS(ns, 'rect');
		r.setAttribute('x', '4'); r.setAttribute('y', '1.75'); r.setAttribute('width', '8'); r.setAttribute('height', '12.5'); r.setAttribute('rx', '2.2');
		var l = document.createElementNS(ns, 'line');
		l.setAttribute('x1', '7'); l.setAttribute('y1', '11.6'); l.setAttribute('x2', '9'); l.setAttribute('y2', '11.6');
		svg.appendChild(r); svg.appendChild(l);
	} else {
		var s = document.createElementNS(ns, 'rect');
		s.setAttribute('x', '1.75'); s.setAttribute('y', '2.5'); s.setAttribute('width', '12.5'); s.setAttribute('height', '8.25'); s.setAttribute('rx', '2');
		var p = document.createElementNS(ns, 'path');
		p.setAttribute('d', 'M5.5 13.5h5M8 10.75v2.75');
		svg.appendChild(s); svg.appendChild(p);
	}
	var tip = isMobile ? '移动终端' : '电脑终端';
	var cls = 'cp-icon-badge ' + (isMobile ? 'is-cat-mobile' : 'is-cat-computer');
	return E('span', { 'class': cls, title: tip, 'aria-label': tip }, [svg]);
}

function renderOperatorIcon(op) {
	var ns = 'http://www.w3.org/2000/svg';
	var svg = document.createElementNS(ns, 'svg');
	svg.setAttribute('aria-hidden', 'true');
	var addFill = function(d, fill) {
		var p = document.createElementNS(ns, 'path');
		p.setAttribute('d', d);
		if (fill) p.setAttribute('fill', fill);
		svg.appendChild(p);
	};
	var addStroke = function(d) {
		var p = document.createElementNS(ns, 'path');
		p.setAttribute('d', d);
		svg.appendChild(p);
	};
	var tip = '未设运营商', tone = 'muted';
	if (op === 'telecom') {
		tip = '中国电信'; tone = 'telecom';
		svg.setAttribute('viewBox', '-40 -65 1685 1685');
		svg.setAttribute('width', '16');
		svg.setAttribute('height', '16');
		addFill('M1014.229 261s-28-31-65-31c0 0-81 0-136 175 0 0-47 153-47 380 0 0 0 214 44 365 0 0 44 153 108 153 0 0 45 0 83-84 0 0 38-84 54-221l120-30s-31 255-127 420c0 0-99 166-224 166 0 0-150 0-256-225 0 0-106-225-106-544 0 0 0-319 106-546 0 0 106-226 256-226 0 0 150 0 257 230l-67 18', 'currentColor');
		addFill('M1436.229 568s-207 171-537 254c0 0-331 82-594 28 0 0-263-56-302-217 0 0-33-134 112-282 0 0 143-147 400-245l17 66s-150 64-233 145c0 0-85 85-66 158 0 0 25 93 201 121 0 0 175 27 402-29 0 0 225-56 369-163 0 0 142-108 118-202 0 0-20-81-164-116l-22-86s187 7 311 69c0 0 127 62 153 167 0 0 41 160-165 332', 'currentColor');
	} else if (op === 'mobile') {
		tip = '中国移动'; tone = 'mobile';
		svg.setAttribute('viewBox', '164.5 15 57 57');
		svg.setAttribute('width', '17');
		svg.setAttribute('height', '17');
		addFill('M217.9 49.2c-4.6-6.1-11.5-12.3-13.4-13.9-1.3-1.1-2.7-1.6-4-1.6-1.3 0-2.6.6-3.7 1.5-.2.2-.5.5-.9.8-2.7 2.3-11.2 10.1-11.4 10.3-.6.6-1.5 1-2.4 1-.8 0-1.7-.4-2.6-1.2-.6-.6-3.5-2.9-6.9-6.7-2.1-2.3-3.8-4.4-3.8-4.4s-.4.8-.6 1.3c-.2.5 0 .7.1.9 1.1 1.6 6.3 7.8 13.4 13.9 1.3 1.1 2.7 1.6 4 1.6 1.3 0 2.6-.6 3.7-1.5.2-.2.6-.5.9-.8 2.7-2.3 7.9-7 10.3-9.3.5-.5.9-.8 1.1-1 .6-.6 1.5-1 2.4-1 .8 0 1.7.4 2.6 1.2 1.5 1.3 4 3.6 6.9 6.6 2.1 2.3 3.8 4.4 3.8 4.4s.4-.8.6-1.4c.1-.3 0-.6-.1-.7', 'var(--cp-op-mobile-green, #95c11f)');
		addFill('M190.5 26.8c-2.4 1.7-12.2 10.8-14.1 13 0 0 1.4 1.5 3.4 3.2.5.5 1.2.4 1.7-.2C185.3 39 193 32.2 194 31.4c2.9-2.5 6.3-2.7 9.4-.4 7.5 5.6 14.2 14.5 15.3 16.2 0 0 .2-.8.3-1.5 0 0 .1-.7-.2-1.3-7.1-10.2-14.6-16.5-17.5-18.1-3.2-1.7-7-2.3-10.8.5', 'currentColor');
		addFill('M182.5 21.4c-4.8 3.9-11.1 9.7-12.7 11.4 0 0 1.2 1.5 3 3.3.4.3.7.2 1.1-.1 4.8-4.6 10-9.4 13-11.7 5.1-3.9 11-4.3 16.9.3 2.2 1.7 4.1 3.4 6.9 6.3 3.6 3.9 5.9 7.2 8.5 10.9 0 0 0-1-.3-2.3 0-.2-.1-.6-.3-.9-.5-1-2.8-4.9-6.1-8.7-6.5-7.6-10.6-9.9-13.3-11.3-3.4-1.8-10.2-2.3-16.7 2.8', 'currentColor');
		addFill('M195.6 59.7c2.4-1.7 12.2-10.8 14.1-13 0 0-1.4-1.5-3.4-3.2-.5-.5-1.2-.4-1.7.2C200.7 47.4 193 54.2 192 55c-2.9 2.5-6.3 2.7-9.4.4-7.5-5.6-14.2-14.5-15.3-16.2 0 0-.2.8-.3 1.5 0 0-.1.7.2 1.3 7.1 10.2 14.6 16.5 17.5 18.1 3.3 1.8 7.1 2.3 10.9-.4', 'currentColor');
		addFill('M203.5 65c4.8-3.9 11.1-9.7 12.7-11.4 0 0-1.2-1.5-3-3.3-.4-.3-.7-.2-1 .1-4.8 4.6-10 9.4-13 11.7-5.1 3.9-11 4.3-16.9-.3-2.2-1.7-4.1-3.4-6.9-6.3-3.6-3.9-5.9-7.2-8.5-10.9 0 0 0 .9.3 2.3.1.2.1.6.3.9.5 1 2.8 4.9 6.1 8.8 6.5 7.6 10.6 9.9 13.3 11.3 3.4 1.7 10.2 2.3 16.6-2.9', 'currentColor');
	} else if (op === 'unicom') {
		tip = '中国联通'; tone = 'unicom';
		svg.setAttribute('viewBox', '70 -13 91 91');
		svg.setAttribute('width', '17');
		svg.setAttribute('height', '17');
		addFill('M128.785 56.0803c-1.4937 1.495-3.915 1.495-5.4137 0-1.4413-1.44-2.7063-2.71-2.7063-2.71l4.0938-4.095-5.1488-5.1475-4.095 4.0975-4.0975-4.0975-5.15 5.1475 4.0975 4.095s-1.27 1.27-2.7075 2.71c-1.4962 1.495-3.9237 1.495-5.4175 0-1.495-1.4937-1.495-3.9212 0-5.415 1.5725-1.57 13.2188-13.3287 13.2188-13.3287s11.7562 11.7587 13.3262 13.3287c1.4975 1.4938 1.4975 3.9213 0 5.415zm-26.545-42.26c-1.495-1.495-1.495-3.9212 0-5.415 1.4938-1.4962 3.9213-1.4962 5.4175 0 1.4375 1.44 2.7075 2.7075 2.7075 2.7075l-4.0975 4.0975 5.15 5.145 4.0975-4.095 4.095 4.095 5.1488-5.145-4.0938-4.0975s1.265-1.2675 2.7063-2.7075c1.4987-1.4962 3.92-1.4962 5.4137 0 1.4975 1.4938 1.4975 3.92 0 5.415-1.57 1.5688-13.3262 13.3275-13.3262 13.3275S103.8125 15.3891 102.24 13.8203zm18.42 18.4225s12.07-12.0662 13.275-13.2725c4.34-4.3425 4.34-11.375 0-15.7162-4.3362-4.3388-11.3737-4.3388-15.7125 0-1.705 1.7025-2.7075 2.7075-2.7075 2.7075s-1.0075-1.005-2.7075-2.7075c-4.3437-4.3388-11.3762-4.3388-15.7175 0-4.34 4.3412-4.34 11.3737 0 15.7162 1.2063 1.2063 13.275 13.2725 13.275 13.2725S98.2963 44.3116 97.09 45.5153c-4.34 4.34-4.34 11.375 0 15.715 4.3413 4.34 11.3738 4.34 15.7175 0 1.7-1.7012 2.7075-2.71 2.7075-2.71s1.0025 1.0088 2.7075 2.71c4.3388 4.34 11.3763 4.34 15.7125 0 4.34-4.34 4.34-11.375 0-15.715-1.205-1.2037-13.275-13.2725-13.275-13.2725zm29.1475 2.7075c-1.495 1.4938-3.9212 1.4938-5.4175 0a4902.0982 4902.0982 0 00-2.7075-2.7075l2.7075-2.7075c1.4963-1.4962 3.9225-1.4962 5.4175 0 .7475.7475 1.1213 1.7263 1.1213 2.7075 0 .9813-.3738 1.96-1.1213 2.7075zm5.15-10.565c-4.3412-4.3425-11.3787-4.3425-15.7175 0-1.2425 1.2438-2.7075 2.7075-2.7075 2.7075l-4.0962-4.0937-5.1475 5.1462 4.0975 4.0975-4.0975 4.095 5.1475 5.1475 4.0962-4.095 2.7075 2.71c4.3388 4.3388 11.3763 4.3388 15.7175 0 2.1688-2.17 3.2538-5.0125 3.2538-7.8575 0-2.8462-1.085-5.6875-3.2538-7.8575zm-68.43 10.565c-1.4975 1.4938-3.9237 1.4938-5.4175 0-.7475-.7475-1.1187-1.7262-1.1187-2.7075 0-.9812.3712-1.96 1.1187-2.7075 1.4938-1.4962 3.92-1.4962 5.4175 0l2.7075 2.7075s-1.4925 1.4913-2.7075 2.7075zm11.9525 6.535l5.15-5.1475-4.1-4.095 4.1-4.0975-5.15-5.1462-4.095 4.0937-2.7075-2.7075c-4.34-4.3425-11.3787-4.3425-15.7175 0-2.1687 2.17-3.2537 5.0113-3.2537 7.8575 0 2.845 1.085 5.6875 3.2537 7.8575 4.3388 4.3388 11.3775 4.3388 15.7175 0 1.2438-1.2437 2.7075-2.71 2.7075-2.71l4.095 4.095', 'currentColor');
	} else {
		svg.setAttribute('viewBox', '0 0 16 16');
		svg.setAttribute('width', '14');
		svg.setAttribute('height', '14');
		svg.setAttribute('fill', 'none');
		svg.setAttribute('stroke', 'currentColor');
		svg.setAttribute('stroke-width', '1.5');
		svg.setAttribute('stroke-linecap', 'round');
		svg.setAttribute('stroke-linejoin', 'round');
		if (op === 'campus') {
			tip = '校园网'; tone = 'campus';
			addStroke('M1.8 6.4L8 3.2l6.2 3.2L8 9.6 1.8 6.4Z');
			addStroke('M4.4 7.8v3.1c0 1 1.6 1.9 3.6 1.9s3.6-.9 3.6-1.9V7.8');
		} else {
			addStroke('M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11Z');
			addStroke('M2.8 8h10.4');
		}
	}
	return E('span', { 'class': 'cp-icon-badge is-op-' + tone, title: tip, 'aria-label': tip }, [svg]);
}

function validIpv4(v) {
	var m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(v || '').trim());
	if (!m) return false;
	for (var i = 1; i <= 4; i++) {
		var n = Number(m[i]);
		if (n < 0 || n > 255) return false;
	}
	return true;
}

function validCidr4(v) {
	var parts = String(v || '').trim().split('/');
	if (parts.length !== 2 || !validIpv4(parts[0])) return false;
	var p = Number(parts[1]);
	return /^\d+$/.test(parts[1]) && p >= 0 && p <= 32;
}

// 校验有效单播 MAC 地址，显式拒绝全零和多播地址。
function validMac(v) {
	var s = String(v || '').trim().toLowerCase();
	if (!/^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/.test(s)) return false;
	if (s === '00:00:00:00:00:00') return false;
	return (parseInt(s.slice(0, 2), 16) % 2) === 0;
}

function validFwmark(v) {
	var m = /^(0[xX][0-9a-fA-F]+)\/(0[xX][0-9a-fA-F]+)$/.exec(String(v || '').trim());
	if (!m) return false;
	var val = parseInt(m[1], 16), mask = parseInt(m[2], 16);
	if (!isFinite(val) || !isFinite(mask)) return false;
	if (val < 0 || val > 0x00ffffff || mask <= 0 || mask > 0x00ffffff) return false;
	return ((val & (~mask & 0x00ffffff)) === 0);
}

function validDstPort(v) {
	var m = /^(tcp|udp):(\d{1,5})$/i.exec(String(v || '').trim());
	if (!m) return false;
	var p = Number(m[2]);
	return p >= 1 && p <= 65535;
}

// 射频能力可按名称索引，空表表示设备没有可用射频。
function availableRadios(cap) {
	var radios = cap.radios;
	return Object.keys(Copy.radios).filter(function(id) {
		if (Array.isArray(radios)) return radios.indexOf(id) >= 0;
		return !radios || !!radios[id];
	});
}

function radioInUse(outlets, id, radio) {
	return outlets.some(function(o) { return o.id !== id && o.enabled === '1' && o.radio === radio; });
}

function wifiError(o, outlets) {
	if (!Object.prototype.hasOwnProperty.call(Copy.radios, o.radio)) return 'invalid_radio';
	if (o.enabled === '1' && radioInUse(outlets, o.id, o.radio)) return 'duplicate_radio';
	// 与路由器一致，按 UTF-8 字节数校验，保留名称和密码首尾的空格。
	var encoder = new TextEncoder();
	var control = /[\x00-\x1f\x7f]/;
	if (!o.ssid || control.test(o.ssid) || encoder.encode(o.ssid).length > 32) return 'invalid_ssid';
	if (o.bssid && !validMac(o.bssid)) return 'invalid_bssid';
	if (!Object.prototype.hasOwnProperty.call(Copy.encryptions, o.encryption)) return 'invalid_encryption';
	if (o.encryption !== 'none') {
		if (!o.key) return o.key_set ? '' : 'invalid_key';
		var length = encoder.encode(o.key).length;
		if (control.test(o.key) || length < 8 || (length > 63 && !/^[0-9a-f]{64}$/i.test(o.key))) return 'invalid_key';
	}
	return '';
}

function normalizeConfig(raw) {
	var c = Object.assign({ global: {}, accounts: [], outlets: [], pins: [] }, raw || {});
	// 仅读取现行契约字段，避免把旧配置中的废弃选项写回去。
	var defaults = {
		enabled: '0',
		mode: 'wired',
		parent: '',
		tcp_mode: 'round_robin',
		hnat_flush_on_failover: '1',
		auto_reboot: '0',
		ping_host: '223.5.5.5',
		ping_fallback: '119.29.29.29',
		ping_extra: '114.114.114.114',
		tcp_probe_host: '',
		interval: 3,
		ping_timeout: 1,
		status_timeout: 2,
		auth_timeout: 10,
		retry_initial: 5,
		retry_max: 300,
		portal: 'http://192.168.200.2:801/eportal/',
		portal_status_url: 'http://192.168.200.2/drcom/chkstatus',
		vpn_only_dst4: []
	};
	Object.keys(defaults).forEach(function(k) {
		if (c.global && c.global[k] != null) defaults[k] = c.global[k];
	});
	c.global = defaults;
	c.global.vpn_only_dst4 = UI.array(c.global.vpn_only_dst4).filter(Boolean);
	c.accounts = UI.array(c.accounts);
	c.outlets = UI.array(c.outlets).map(function(o) {
		var item = Object.assign({}, o);
		delete item.key;
		if (item.radio && !item.encryption) item.encryption = 'none';
		return item;
	});
	c.pins = UI.array(c.pins);
	return c;
}

return view.extend({
	load: function() {
		ensureStylesheet();
		return Promise.all([api.config(), api.status()]).then(function(r) {
			var data = r.map(check);
			if (!data[0].config || !data[0].config.global) return null;
			return data;
		}).catch(function() { return null; });
	},

	// 手动和定时重试共用同一请求。拿到完整数据后才初始化轮询和表单。
	waitForRouter: function() {
		var self = this, timer, busy = false;
		var button = UI.btn('立即重试', retry);
		var panel = E('div', { 'class': 'cp-app' }, [
			UI.card('校园网多拨', [E('div', { 'class': 'cp-banner is-warn', role: 'status' }, [
				E('span', {}, '正在等待路由器/无线重载恢复，3 秒后自动重试…'), button
			])])
		]);
		function retry() {
			if (busy || !panel.isConnected) return;
			window.clearTimeout(timer);
			busy = true;
			button.disabled = true;
			return self.load().then(function(data) {
				if (!panel.isConnected) return;
				if (data) panel.replaceWith(self.render(data));
				else timer = window.setTimeout(retry, 3000);
			}).finally(function() {
				busy = false;
				button.disabled = false;
			});
		}
		timer = window.setTimeout(retry, 3000);
		return panel;
	},

	render: function(data) {
		if (!data) return this.waitForRouter();
		var self = this;
		this.version = data[0].version || data[1].version || version;
		this.cfg = normalizeConfig(data[0].config);
		this.cap = data[0].capabilities || {};
		this.lastStatus = data[1] || {};
		this.readonly = (typeof L.hasViewPermission === 'function') ? !L.hasViewPermission() : false;
		this.dirty = false;
		this.activeTab = 'overview';
		this.eventFilter = 'all';
		this.outletCardMap = {};
		this.expandedOutlets = {};
		this.pollTick = 0;

		/* Top Header */
		this.headerPill = UI.pill('加载中', 'muted');
		this.dirtyBadge = E('span', { 'class': 'cp-dirty-dot', hidden: '' }, '● 有未保存修改');
		this.enableToggle = UI.toggle(this.cfg.global.enabled === '1', function(val) {
			self.cfg.global.enabled = val ? '1' : '0';
			self.markDirty();
		}, '启用服务', this.readonly);

		var header = E('div', { 'class': 'cp-header' }, [
			E('div', { 'class': 'cp-header-left' }, [
				E('h2', { 'class': 'cp-title' }, '校园网多拨'),
				this.headerPill,
				this.dirtyBadge
			]),
			E('div', { 'class': 'cp-header-actions' }, [
				this.enableToggle,
				UI.btn('重登全部', function() { return self.doRelogin('all'); }, null, { disabled: this.readonly ? '' : null }),
				UI.btn('预览变更', function() { return self.showPreview(); })
			])
		]);

		/* 主标签栏 */
		var tabDefs = [
			['overview', '总览'],
			['outlets', '出口与账号'],
			['routing', '分流与内穿'],
			['hqos', '流控'],
			['system', '系统与诊断']
		];
		this.tabButtons = {};
		this.tabPanes = {};

		var tabBar = E('div', { 'class': 'cp-tabs', role: 'tablist' }, tabDefs.map(function(t) {
			var b = E('button', {
				type: 'button',
				'class': 'cp-tab' + (t[0] === self.activeTab ? ' is-active' : ''),
				role: 'tab',
				'aria-selected': t[0] === self.activeTab ? 'true' : 'false',
				click: function() { self.switchTab(t[0]); }
			}, t[1]);
			self.tabButtons[t[0]] = b;
			return b;
		}));

		this.tabPanes.overview = this.buildOverviewPane();
		this.tabPanes.outlets = this.buildOutletsPane();
		this.tabPanes.routing = this.buildRoutingPane();
		// 流控草稿独立跟踪脏状态，统一并入 LuCI 底部保存/重置动作栏；轮询不覆盖草稿。
		this.hqos = HQoS.create({
			readonly: this.readonly,
			outlets: function() { return self.cfg.outlets; },
			outletLabel: function(o, idx) {
				var acc = self.findAccount(o.account);
				var name = self.configOutletLabel(o, idx);
				return acc && (acc.label || acc.username) ? (name + ' · ' + (acc.label || acc.username)) : name;
			},
			onDirtyChange: function(isDirty) {
				if (isDirty) self.markDirty('hqos');
				else self.updateDirtyBadge();
			},
			onCapacitySaved: function(caps) {
				self.mergeOutletCapacities(caps);
				self.applyStatus(self.lastStatus);
			},
			hardware: function() { return self.cap.hnat || {}; },
			status: function() { return api.hqos_status().then(check); },
			save: function(config) { return api.hqos_save(JSON.stringify(config)).then(check); }
		});
		this.tabPanes.hqos = this.hqos.el;
		this.tabPanes.system = this.buildSystemPane();

		Object.keys(this.tabPanes).forEach(function(k) {
			if (k !== self.activeTab) self.tabPanes[k].setAttribute('hidden', '');
		});

		var root = E('div', { 'class': 'cp-app' }, [
			header,
			tabBar,
			this.tabPanes.overview,
			this.tabPanes.outlets,
			this.tabPanes.routing,
			this.tabPanes.hqos,
			this.tabPanes.system
		]);

		this.applyStatus(this.lastStatus);
		this.refreshConfigViews();
		this.syncGlobalControls();

		poll.add(function() {
			self.pollTick++;
			if (document.hidden) return;
			if (self.activeTab === 'hqos' && self.pollTick % 3 === 0) return self.hqos.refresh();
			if (self.activeTab !== 'overview' && self.activeTab !== 'system' && (self.pollTick % 5) !== 0) return;
			return self.refreshStatus();
		}, 2);

		return root;
	},

	switchTab: function(id) {
		var self = this;
		this.activeTab = id;
		Object.keys(this.tabButtons).forEach(function(k) {
			var on = k === id;
			self.tabButtons[k].classList.toggle('is-active', on);
			self.tabButtons[k].setAttribute('aria-selected', on ? 'true' : 'false');
			if (on) self.tabPanes[k].removeAttribute('hidden');
			else self.tabPanes[k].setAttribute('hidden', '');
		});
		if (id === 'overview' || id === 'system' || id === 'routing') {
			this.applyStatus(this.lastStatus);
		}
		if (id === 'hqos') return this.hqos.refresh();
	},

	updateDirtyBadge: function() {
		var anyDirty = !!(this.dirty || (this.hqos && typeof this.hqos.isDirty === 'function' && this.hqos.isDirty()));
		if (anyDirty) this.dirtyBadge.removeAttribute('hidden');
		else this.dirtyBadge.setAttribute('hidden', '');
	},

	// 区分主配置修改与流控修改：仅流控脏时不误标主配置脏，避免触发多余的无线重载。
	markDirty: function(source) {
		if (source !== 'hqos') this.dirty = true;
		this.updateDirtyBadge();
	},

	clearDirty: function() {
		this.dirty = false;
		this.updateDirtyBadge();
	},

	mergeOutletCapacities: function(caps) {
		if (!caps) return;
		this.cfg.outlets.forEach(function(o) {
			if (caps[o.id]) {
				o.download_mbps = caps[o.id].download_mbps;
				o.upload_mbps = caps[o.id].upload_mbps;
			}
		});
	},

	findAccount: function(id) {
		for (var i = 0; i < this.cfg.accounts.length; i++) {
			if (this.cfg.accounts[i].id === id) return this.cfg.accounts[i];
		}
		return null;
	},

	findOutlet: function(id) {
		for (var i = 0; i < this.cfg.outlets.length; i++) {
			if (this.cfg.outlets[i].id === id) return this.cfg.outlets[i];
		}
		return null;
	},

	outletDeviceLabel: function(id) {
		var live = UI.array(this.lastStatus.outlets).find(function(o) { return o.id === id; });
		if (live && live.device) return live.device;
		return id || '—';
	},

	// 表单按草稿模式标注出口。运行中的实际设备名以 status 为准。
	configOutletLabel: function(o, idx) {
		if (this.cfg.global.mode === 'wireless') return Copy.radios[o.radio] || ('待选频段 ' + (idx + 1));
		if (this.lastStatus.mode === 'wired') {
			var live = UI.array(this.lastStatus.outlets).find(function(item) {
				return item.id === o.id && item.slot === idx + 1;
			});
			if (live && live.device) return live.device;
		}
		return '有线出口 ' + (idx + 1);
	},

	isAccountComplete: function(a) {
		return !!(a && a.username && a.operator && (a.password_set || a.password));
	},

	/* ==================== TAB 1: OVERVIEW ==================== */
	buildOverviewPane: function() {
		this.bannersNode = E('div', { 'class': 'cp-banners', 'aria-live': 'polite' });
		this.kpiOutlets = UI.kpi('活跃出口', '—', '等待状态');
		this.kpiThroughput = UI.kpi('实时聚合吞吐', '—', '—');
		this.kpiPolicy = UI.kpi('分流与加速', '—', '—');
		this.kpiHealth = UI.kpi('运行状态', '—', '—');

		this.outletGrid = E('div', { 'class': 'cp-outlet-grid' });
		this.outletEmpty = E('div', { 'class': 'cp-card', hidden: '' }, [
			E('div', { 'class': 'cp-empty' }, '尚未启用任何出口，请前往「出口与账号」配置后保存并应用。')
		]);

		return E('div', { 'class': 'cp-pane' }, [
			this.bannersNode,
			E('div', { 'class': 'cp-kpi-grid' }, [
				this.kpiOutlets.el,
				this.kpiThroughput.el,
				this.kpiPolicy.el,
				this.kpiHealth.el
			]),
			this.outletEmpty,
			this.outletGrid
		]);
	},

	ensureOutletCard: function(id) {
		if (this.outletCardMap[id]) return this.outletCardMap[id];
		var self = this;
		var ref = {
			id: id,
			titleWrap: E('div', { 'class': 'cp-outlet-id' }),
			statePill: UI.pill('—', 'muted'),
			wifi: E('div', { 'class': 'cp-wifi-status' }),
			dlText: E('span', { 'class': 'cp-num' }, '↓ 0.0 / 50 M'),
			dlPct: E('span', { 'class': 'cp-num cp-muted' }, '0%'),
			dlFill: E('div', { 'class': 'cp-bar-fill' }),
			ulText: E('span', { 'class': 'cp-num' }, '↑ 0.0 / 80 M'),
			ulPct: E('span', { 'class': 'cp-num cp-muted' }, '0%'),
			ulFill: E('div', { 'class': 'cp-bar-fill is-up' }),
			metaLeft: E('div', { 'class': 'cp-outlet-meta-left' }),
			detailBox: E('div', { 'class': 'cp-outlet-detail', hidden: '' }),
			detailBtn: null
		};

		ref.detailBtn = UI.btn('详情', function() {
			var open = !self.expandedOutlets[id];
			self.expandedOutlets[id] = open;
			if (open) ref.detailBox.removeAttribute('hidden');
			else ref.detailBox.setAttribute('hidden', '');
			ref.detailBtn.textContent = open ? '收起' : '详情';
		}, 'is-sm is-ghost');

		var reloginBtn = UI.btn('重登', function() { return self.doRelogin(id); }, 'is-sm', { disabled: self.readonly ? '' : null });

		ref.el = E('article', { 'class': 'cp-outlet-card' }, [
			E('div', { 'class': 'cp-outlet-head' }, [ref.titleWrap, ref.statePill]),
			ref.wifi,
			E('div', { 'class': 'cp-meter-row' }, [
				E('div', {}, [
					E('div', { 'class': 'cp-meter-label' }, [ref.dlText, ref.dlPct]),
					E('div', { 'class': 'cp-bar' }, [ref.dlFill])
				]),
				E('div', {}, [
					E('div', { 'class': 'cp-meter-label' }, [ref.ulText, ref.ulPct]),
					E('div', { 'class': 'cp-bar' }, [ref.ulFill])
				])
			]),
			E('div', { 'class': 'cp-outlet-meta' }, [
				ref.metaLeft,
				E('div', { 'class': 'cp-row-actions' }, [ref.detailBtn, reloginBtn])
			]),
			ref.detailBox
		]);

		this.outletCardMap[id] = ref;
		return ref;
	},

	/* ==================== TAB 2: OUTLETS & ACCOUNTS ==================== */
	buildOutletsPane: function() {
		var self = this;
		this.outletsTbody = E('tbody');
		this.accountsTbody = E('tbody');

		this.modeCtrl = UI.segmented([
			{ value: 'wired', label: '有线多拨' },
			{ value: 'wireless', label: '无线双拨' }
		], this.cfg.global.mode, function(mode) {
			if (mode === self.cfg.global.mode) return;
			// 只迁移整组有线默认值，任意一项已自定义就保留原组合。
			var g = self.cfg.global;
			if (g.mode === 'wired' && mode === 'wireless' &&
				[2, 3].indexOf(Number(g.interval)) >= 0 && Number(g.ping_timeout) === 1 && Number(g.status_timeout) === 2) {
				g.interval = 5;
				g.ping_timeout = 3;
				g.status_timeout = 4;
			}
			g.mode = mode;
			self.syncGlobalControls();
			self.markDirty();
			self.refreshConfigViews();
		}, this.readonly);
		this.cParent = UI.select('', [], { disabled: this.readonly ? '' : null });
		this.cParent.addEventListener('change', function() {
			self.cfg.global.parent = self.cParent.value;
			self.markDirty();
		});
		this.parentRow = UI.field('有线上游接口', this.cParent, '在物理 WAN 口上最多创建 10 路 MACVLAN 出口。');
		this.wirelessNote = E('div', { 'class': 'cp-muted', 'aria-live': 'polite' });
		var modeCard = UI.card('接入模式', [
			E('div', { 'class': 'cp-form' }, [
				UI.field('上游类型', [this.modeCtrl, this.wirelessNote]),
				this.parentRow
			])
		]);
		this.addOutletBtn = UI.btn('新增出口', function() { self.openOutletModal(null); }, 'is-primary is-sm');
		var outletsCard = UI.card('认证出口', [
			E('div', { 'class': 'cp-table-wrap' }, [
				E('table', { 'class': 'cp-table' }, [
					E('thead', {}, E('tr', {}, ['启用', '出口', '关联账号', '类别', '权重', '操作'].map(function(h) { return E('th', {}, h); }))),
					this.outletsTbody
				])
			])
		], this.addOutletBtn, true);

		var accountsCard = UI.card('校园网账号', [
			E('div', { 'class': 'cp-table-wrap' }, [
				E('table', { 'class': 'cp-table' }, [
					E('thead', {}, E('tr', {}, ['别名', '账号', '运营商', '密码', '关联出口', '操作'].map(function(h) { return E('th', {}, h); }))),
					this.accountsTbody
				])
			])
		], UI.btn('新增账号', function() { self.openAccountModal(null); }, 'is-sm', { disabled: this.readonly ? '' : null }), true);

		return E('div', { 'class': 'cp-pane' }, [modeCard, outletsCard, accountsCard]);
	},

	renderOutletsTable: function() {
		var self = this;
		var wireless = this.cfg.global.mode === 'wireless';
		var available = availableRadios(this.cap);
		var limit = wireless ? 2 : 10;
		this.modeCtrl._setValue(this.cfg.global.mode);
		this.parentRow.hidden = wireless;
		this.wirelessNote.hidden = !wireless;
		this.wirelessNote.textContent = !available.length || this.cap.wireless_reconnect === false ? Copy.error('wireless_unavailable')
			: this.cfg.outlets.length > limit ? '无线模式最多保留两个出口，请手动删除多余出口或切回有线。'
			: '每个频段可启用一个出口（无线双拨直接使用射频硬件 MAC）。编辑出口可扫描热点并锁定 BSSID。';
		this.addOutletBtn.disabled = this.readonly || this.cfg.outlets.length >= limit;
		this.addOutletBtn.title = this.cfg.outlets.length >= limit ? Copy.error('outlet_limit') : '';
		if (!this.cfg.outlets.length) {
			this.outletsTbody.replaceChildren(E('tr', {}, E('td', { colspan: 6, 'class': 'cp-empty' }, '暂无认证出口，请点击右上角「新增出口」。')));
			return;
		}
		var rows = this.cfg.outlets.map(function(o, idx) {
			var acc = self.findAccount(o.account);
			var incomplete = o.enabled === '1' && !self.isAccountComplete(acc);
			var accCell = acc
				? [E('span', {}, acc.label || acc.username), ' ', renderOperatorIcon(acc.operator)]
				: [UI.tag('未关联', 'warn')];
			if (incomplete) accCell.push(' ', UI.tag('信息不全', 'warn'));

			var device = [E('span', {}, self.configOutletLabel(o, idx))];
			if (wireless) {
				var problem = wifiError(o, self.cfg.outlets);
				if (!problem && available.indexOf(o.radio) < 0) problem = 'wireless_unavailable';
				device.push(E('div', { 'class': 'cp-muted' }, [UI.ssidLabel(o.ssid, '未配置热点')]));
				if (problem) device.push(E('div', { 'class': 'cp-field-error' }, Copy.error(problem)));
			}
			var sw = UI.toggle(o.enabled === '1', function(val) {
				if (wireless && val && o.radio && radioInUse(self.cfg.outlets, o.id, o.radio)) {
					sw._setChecked(false);
					return notifyError(new Error(Copy.error('duplicate_radio')));
				}
				o.enabled = val ? '1' : '0';
				self.markDirty();
				self.renderOutletsTable();
			}, null, self.readonly);

			return E('tr', { 'class': incomplete ? 'is-row-warn' : '' }, [
				E('td', {}, sw),
				E('td', {}, device),
				E('td', {}, accCell),
				E('td', {}, renderCategoryIcon(o.category)),
				E('td', { 'class': 'cp-num' }, String(o.weight || 1)),
				E('td', {}, E('div', { 'class': 'cp-row-actions' }, [
					UI.btn('编辑', function() { self.openOutletModal(idx); }, 'is-sm', { disabled: self.readonly ? '' : null }),
					UI.btn('重登', function() { return self.doRelogin(o.id); }, 'is-sm is-ghost', { disabled: self.readonly ? '' : null }),
					UI.btn('删除', function() {
						var removed = self.cfg.outlets.splice(idx, 1)[0];
						if (removed && removed.id) {
							self.cfg.pins.forEach(function(p) {
								if (p.preferred_outlet === removed.id) p.preferred_outlet = '';
							});
						}
						self.markDirty();
						self.refreshConfigViews();
					}, 'is-sm is-danger', { disabled: self.readonly ? '' : null })
				]))
			]);
		});
		this.outletsTbody.replaceChildren.apply(this.outletsTbody, rows);
	},

	renderAccountsTable: function() {
		var self = this;
		if (!this.cfg.accounts.length) {
			this.accountsTbody.replaceChildren(E('tr', {}, E('td', { colspan: 6, 'class': 'cp-empty' }, '暂无校园网账号，请先新增账号再分配给出口。')));
			return;
		}
		var rows = this.cfg.accounts.map(function(a, idx) {
			var refs = [];
			self.cfg.outlets.forEach(function(o, oi) {
				if (o.account === a.id) refs.push(self.configOutletLabel(o, oi));
			});
			var inUse = refs.length > 0;
			var delBtn = UI.btn('删除', function() {
				if (inUse) return;
				self.cfg.accounts.splice(idx, 1);
				self.markDirty();
				self.refreshConfigViews();
			}, 'is-sm is-danger', {
				disabled: (inUse || self.readonly) ? '' : null,
				title: inUse ? ('正被 ' + refs.join(', ') + ' 使用，解除关联后可删除') : ''
			});

			return E('tr', {}, [
				E('td', {}, E('strong', {}, a.label || '—')),
				E('td', { 'class': 'cp-mono' }, a.username || '—'),
				E('td', {}, renderOperatorIcon(a.operator)),
				E('td', {}, (a.password_set || a.password) ? UI.tag('已保存', 'ok') : UI.tag('未设置', 'warn')),
				E('td', { 'class': 'cp-mono cp-muted' }, inUse ? refs.join(', ') : '—'),
				E('td', {}, E('div', { 'class': 'cp-row-actions' }, [
					UI.btn('编辑', function() { self.openAccountModal(idx); }, 'is-sm', { disabled: self.readonly ? '' : null }),
					delBtn
				]))
			]);
		});
		this.accountsTbody.replaceChildren.apply(this.accountsTbody, rows);
	},

	openOutletModal: function(idx) {
		var self = this;
		var isNew = idx === null;
		var wireless = this.cfg.global.mode === 'wireless';
		if (isNew && this.cfg.outlets.length >= (wireless ? 2 : 10)) {
			return notifyError(new Error(Copy.error('outlet_limit')));
		}
		var orig = isNew
			? { id: UI.genId('o'), enabled: '1', account: '', category: 'computer', mac: wireless ? '' : UI.genLocalMac(), weight: 1, download_mbps: 50, upload_mbps: 80 }
			: Object.assign({}, this.cfg.outlets[idx]);

		var accChoices = [['', '请选择']].concat(this.cfg.accounts.map(function(a) {
			return [a.id, (a.label || a.username || a.id) + ' (' + Copy.operatorLabel(a.operator) + ')'];
		}));

		var fEnabled = orig.enabled === '1';
		var cToggle = UI.toggle(fEnabled, function(v) { fEnabled = v; }, '参与认证与分流');
		var cAcc = UI.select(orig.account, accChoices);
		var cCat = UI.select(orig.category, Copy.categoryOptions);
		var cWeight = UI.textInput(orig.weight || 1, { type: 'number', min: 1, max: 100 });
		// 无线模式默认留空以跟随射频硬件 MAC；有线切到无线的旧出口首次编辑也默认清空随机 MAC。
		var initialMac = (wireless && !orig.radio) ? '' : (orig.mac || '');
		var cMac = UI.textInput(initialMac, {
			placeholder: wireless ? '留空跟随射频硬件 MAC' : '02:xx:xx:xx:xx:xx',
			'class': 'cp-mono'
		});
		var errNode = E('div', { 'class': 'cp-field-error' });

		var genBtn = UI.btn('随机生成', function() { cMac.value = UI.genLocalMac(); }, 'is-sm');

		var editor;
		var available = availableRadios(this.cap);
		if (wireless) {
			if (!orig.radio) orig.radio = available.find(function(id) {
				return !radioInUse(self.cfg.outlets, orig.id, id);
			}) || available[0];
			editor = UI.wifiEditor(orig, available, function(radio) {
				return api.scan(radio).then(check);
			});
		}

		ui.showModal(isNew ? '新增认证出口' : ('编辑出口 · ' + self.configOutletLabel(orig, idx)), [
			E('div', { 'class': 'cp-app' }, [
				E('div', { 'class': 'cp-form' }, [
					UI.field('启用出口', cToggle),
					editor ? editor.el : '',
					UI.field('关联账号', cAcc),
					UI.field('终端类别', cCat),
					UI.field('分流权重', cWeight, '1–100 整数，默认 1。上下行容量请在「流控」页统一设置。'),
					UI.fold('接口身份设置', [
						wireless
							? UI.field('硬件 MAC 校验（可选）', cMac, '无线双拨直接使用 apcli0 / apclix0 的射频硬件 MAC（驱动不支持自定义 STA MAC），请保持留空。')
							: UI.field('稳定 MAC', E('div', { 'class': 'cp-field-inline' }, [cMac, genBtn]), '各出口须使用唯一的本地单播 MAC。')
					], false),
					errNode
				])
			]),
			E('div', { 'class': 'right', style: 'margin-top:16px;display:flex;justify-content:flex-end;gap:8px' }, [
				UI.btn('取消', ui.hideModal),
				UI.btn('确定', function() {
					var w = Number(cWeight.value);
					var mac = cMac.value.trim().toLowerCase();
					if (!Number.isInteger(w) || w < 1 || w > 100) {
						errNode.textContent = Copy.error('invalid_weight'); return;
					}
					if (mac && !validMac(mac)) {
						errNode.textContent = Copy.error('invalid_mac'); return;
					}
					if (mac && self.cfg.outlets.some(function(o, oi) { return oi !== idx && (o.mac || '').toLowerCase() === mac; })) {
						errNode.textContent = Copy.error('duplicate_mac'); return;
					}
					var next = Object.assign({}, orig, {
						enabled: fEnabled ? '1' : '0',
						account: cAcc.value,
						category: cCat.value,
						download_mbps: Number(orig.download_mbps) || 50,
						upload_mbps: Number(orig.upload_mbps) || 80,
						weight: w,
						mac: wireless ? mac : (mac || UI.genLocalMac())
					});
					if (editor) {
						delete next.key;
						Object.assign(next, editor.read());
						var problem = wifiError(next, self.cfg.outlets);
						if (problem) { errNode.textContent = Copy.error(problem); return; }
					}
					if (isNew) self.cfg.outlets.push(next);
					else self.cfg.outlets[idx] = next;
					self.markDirty();
					self.refreshConfigViews();
					ui.hideModal();
				}, 'is-primary')
			])
		]);
	},

	openAccountModal: function(idx) {
		var self = this;
		var isNew = idx === null;
		if (isNew && this.cfg.accounts.length >= 32) {
			return notifyError(new Error(Copy.error('account_limit')));
		}
		var orig = isNew
			? { id: UI.genId('a'), label: '', username: '', operator: '', password: '', password_set: false }
			: Object.assign({}, this.cfg.accounts[idx]);

		var cLabel = UI.textInput(orig.label, { placeholder: '例如：hx / 宿舍电信' });
		var cUser = UI.textInput(orig.username, { placeholder: '校园网登录账号' });
		var cOp = UI.select(orig.operator, Copy.operatorOptions);
		var cPass = UI.textInput('', { type: 'password', autocomplete: 'new-password', placeholder: orig.password_set ? '已保存，留空保持不变' : '请输入密码' });
		var errNode = E('div', { 'class': 'cp-field-error' });

		ui.showModal(isNew ? '新增校园网账号' : '编辑账号', [
			E('div', { 'class': 'cp-app' }, [
				E('div', { 'class': 'cp-form' }, [
					UI.field('别名', cLabel),
					UI.field('账号', cUser),
					UI.field('运营商', cOp),
					UI.field('密码', cPass),
					errNode
				])
			]),
			E('div', { 'class': 'right', style: 'margin-top:16px;display:flex;justify-content:flex-end;gap:8px' }, [
				UI.btn('取消', ui.hideModal),
				UI.btn('确定', function() {
					var user = cUser.value.trim();
					var op = cOp.value;
					var pass = cPass.value;
					if (!user || !op || (!orig.password_set && !pass)) {
						errNode.textContent = '请完整填写账号、运营商与密码。'; return;
					}
					var next = Object.assign(orig, {
						label: cLabel.value.trim() || user,
						username: user,
						operator: op
					});
					if (pass) { next.password = pass; next.password_set = true; }
					if (isNew) self.cfg.accounts.push(next);
					else self.cfg.accounts[idx] = next;
					self.markDirty();
					self.refreshConfigViews();
					ui.hideModal();
				}, 'is-primary')
			])
		]);
	},

	/* ==================== TAB 3: ROUTING & TRAVERSAL ==================== */
	buildRoutingPane: function() {
		var self = this;

		this.tcpModeCtrl = UI.segmented([
			{ value: 'round_robin', label: '连接轮询（多线程聚合）' },
			{ value: 'pcc', label: '会话保持（源目哈希）' }
		], this.cfg.global.tcp_mode, function(val) {
			self.cfg.global.tcp_mode = val;
			self.markDirty();
		}, this.readonly);

		var strategyCard = UI.card('分流策略', [
			E('div', { 'class': 'cp-form' }, [
				UI.field('TCP 分流模式', this.tcpModeCtrl, '连接轮询可聚合多线程下载吞吐；会话保持可使同终端访问同目标固定出口。'),
				UI.field('UDP 分配策略', E('div', { 'class': 'cp-field-inline' }, [
					UI.tag('端点一致哈希 · 256 桶', 'accent'),
					E('span', { 'class': 'cp-muted' }, '同源地址与源端口固定出口，保障 P2P 打洞与游戏稳定。')
				]))
			])
		]);

		this.pinsTbody = E('tbody');
		var pinsCard = UI.card('内穿与固定出口', [
			E('div', { 'class': 'cp-table-wrap' }, [
				E('table', { 'class': 'cp-table' }, [
					E('thead', {}, E('tr', {}, ['启用', '服务', '配置方式', '绑定出口与状态', '操作'].map(function(h) { return E('th', {}, h); }))),
					this.pinsTbody
				])
			])
		], UI.btn('新增规则', function() { self.openPinModal(null); }, 'is-primary is-sm', { disabled: this.readonly ? '' : null }), true);

		this.vpnChips = E('div', { 'class': 'cp-chips' });
		this.vpnInput = UI.textInput('', { placeholder: '输入 IPv4 CIDR，例如 192.168.50.0/24', 'class': 'cp-mono', disabled: this.readonly ? '' : null });
		this.vpnErr = E('div', { 'class': 'cp-field-error' });

		var addCidr = function() {
			var v = self.vpnInput.value.trim();
			if (!validCidr4(v)) { self.vpnErr.textContent = Copy.error('invalid_vpn_only_dst4'); return; }
			if (self.cfg.global.vpn_only_dst4.indexOf(v) === -1) {
				self.cfg.global.vpn_only_dst4.push(v);
				self.markDirty();
				self.renderVpnChips();
			}
			self.vpnInput.value = '';
			self.vpnErr.textContent = '';
		};

		var vpnCard = UI.card('VPN 专有网段（防泄漏）', [
			E('p', { 'class': 'cp-muted', style: 'margin:0 0 12px' }, '列表内的远端私网段严禁经校园网出口转发，防止虚拟隧道断开时私网流量外泄。'),
			this.vpnChips,
			E('div', { 'class': 'cp-field-inline', style: 'max-width:440px' }, [
				this.vpnInput,
				UI.btn('添加', addCidr, 'is-sm', { disabled: this.readonly ? '' : null })
			]),
			this.vpnErr
		]);

		return E('div', { 'class': 'cp-pane' }, [strategyCard, pinsCard, vpnCard]);
	},

	builtinPinSpecs: function() {
		var services = (this.cap && this.cap.services) || {};
		var tsPort = String((services.tailscale && services.tailscale.port) || 41641);
		var npGid = String((services.natpierce && services.natpierce.gid) || 6550);
		var etGid = String((services.easytier && services.easytier.gid) || 6551);
		return {
			tailscale: {
				key: 'tailscale',
				id: 'pin_ts',
				name: 'Tailscale',
				label: 'Tailscale（自动配置）',
				scope: 'output',
				match_type: 'fwmark',
				match_value: '0x00080000/0x00ff0000',
				inbound_udp_port: tsPort,
				priority: 20,
				summary: 'fwmark 0x00080000/0x00ff0000 · 入站 UDP ' + tsPort,
				shortDesc: '自动配置 · UDP ' + tsPort
			},
			natpierce: {
				key: 'natpierce',
				id: 'pin_np',
				name: '皎月连',
				label: '皎月连（自动配置）',
				scope: 'output',
				match_type: 'skgid',
				match_value: npGid,
				inbound_udp_port: '',
				priority: 10,
				summary: '进程组 GID ' + npGid,
				shortDesc: '自动配置 · GID ' + npGid
			},
			easytier: {
				key: 'easytier',
				id: 'pin_et',
				name: 'EasyTier',
				label: 'EasyTier（自动配置）',
				scope: 'output',
				match_type: 'skgid',
				match_value: etGid,
				inbound_udp_port: '11010',
				priority: 30,
				summary: '进程组 GID ' + etGid + ' · 入站 UDP 11010',
				shortDesc: '自动配置 · GID ' + etGid + ' / UDP 11010'
			},
			zerotier: {
				key: 'zerotier',
				id: 'pin_zt',
				name: 'ZeroTier',
				label: 'ZeroTier（自动配置）',
				scope: 'output',
				match_type: 'udp_sport',
				match_value: '9993',
				inbound_udp_port: '9993',
				priority: 40,
				summary: '源 UDP 9993 · 入站 UDP 9993',
				shortDesc: '自动配置 · UDP 9993'
			}
		};
	},

	detectPinServiceKey: function(p) {
		if (!p || p.scope !== 'output') return 'custom';
		var specs = this.builtinPinSpecs();
		if (p.id === 'pin_ts' || (p.match_type === 'fwmark' && /^0x0*80000\/0x0*ff0000$/i.test(String(p.match_value || '').trim()))) return 'tailscale';
		if (p.id === 'pin_np' || (p.match_type === 'skgid' && String(p.match_value || '').trim() === specs.natpierce.match_value)) return 'natpierce';
		if (p.id === 'pin_et' || (p.match_type === 'skgid' && String(p.match_value || '').trim() === specs.easytier.match_value) || (p.match_type === 'udp_sport' && String(p.match_value || '').trim() === '11010')) return 'easytier';
		if (p.id === 'pin_zt' || (p.match_type === 'udp_sport' && String(p.match_value || '').trim() === '9993')) return 'zerotier';
		return 'custom';
	},

	allocPinPriority: function(scope, preferred, ignoreIdx) {
		var used = {};
		this.cfg.pins.forEach(function(p, i) {
			if (i !== ignoreIdx && p.scope === scope) used[Number(p.priority)] = true;
		});
		if (!used[preferred]) return preferred;
		for (var n = preferred + 1; n <= 1000; n++) if (!used[n]) return n;
		for (var m = 1; m < preferred; m++) if (!used[m]) return m;
		return preferred;
	},

	renderPinsTable: function() {
		var self = this;
		var specs = this.builtinPinSpecs();
		var rtMap = {};
		UI.array(this.lastStatus && this.lastStatus.pins).forEach(function(p) { rtMap[p.id] = p; });

		if (!this.cfg.pins.length) {
			this.pinsTbody.replaceChildren(E('tr', {}, E('td', { colspan: 5, 'class': 'cp-empty' }, '暂无固定出口规则，点击右上角「新增规则」选择 Tailscale、皎月连等服务即可自动配置。')));
			return;
		}

		var outletOptions = [['', '自动（首个健康出口）']].concat(this.cfg.outlets.map(function(o, oi) {
			var acc = self.findAccount(o.account);
			return [o.id, self.configOutletLabel(o, oi) + (acc ? (' · ' + (acc.label || acc.username)) : '')];
		}));

		var rows = this.cfg.pins.map(function(p, idx) {
			var rt = rtMap[p.id];
			var svcKey = self.detectPinServiceKey(p);
			var spec = specs[svcKey];

			var sw = UI.toggle(p.enabled === '1', function(v) {
				p.enabled = v ? '1' : '0';
				self.markDirty();
			}, null, self.readonly);

			var outletSel = UI.select(p.preferred_outlet || '', outletOptions, { disabled: self.readonly ? '' : null });
			outletSel.addEventListener('change', function() {
				p.preferred_outlet = outletSel.value;
				if (spec) {
					p.scope = spec.scope;
					p.match_type = spec.match_type;
					p.match_value = spec.match_value;
					p.inbound_udp_port = spec.inbound_udp_port;
				}
				self.markDirty();
			});

			var activeBadge = rt && rt.state === 'active'
				? UI.tag('活跃 ' + rt.active_device, 'ok')
				: rt && rt.state === 'unavailable'
					? UI.tag('无可用出口', 'warn')
					: rt && rt.state === 'disabled'
						? UI.tag('已停用', 'muted')
						: '';

			var matchSummary = spec
				? spec.shortDesc
				: ((p.scope === 'lan' ? '局域网 · ' : '本机 · ') + Copy.matchTypeLabel(p.scope, p.match_type) + ' ' + (p.match_value || '—'));

			return E('tr', {}, [
				E('td', {}, sw),
				E('td', {}, [E('strong', {}, p.name || p.id)]),
				E('td', { 'class': 'cp-mono cp-muted' }, matchSummary),
				E('td', {}, E('div', { 'class': 'cp-inline-outlet' }, activeBadge ? [outletSel, activeBadge] : [outletSel])),
				E('td', {}, E('div', { 'class': 'cp-row-actions' }, [
					UI.btn('编辑', function() { self.openPinModal(idx); }, 'is-sm', { disabled: self.readonly ? '' : null }),
					UI.btn('删除', function() {
						self.cfg.pins.splice(idx, 1);
						self.markDirty();
						self.renderPinsTable();
					}, 'is-sm is-danger', { disabled: self.readonly ? '' : null })
				]))
			]);
		});
		this.pinsTbody.replaceChildren.apply(this.pinsTbody, rows);
	},

	renderVpnChips: function() {
		var self = this;
		var list = this.cfg.global.vpn_only_dst4 || [];
		if (!list.length) {
			this.vpnChips.replaceChildren(E('span', { 'class': 'cp-muted' }, '未配置专有网段'));
			return;
		}
		this.vpnChips.replaceChildren.apply(this.vpnChips, list.map(function(cidr, idx) {
			var nodes = [cidr];
			if (!self.readonly) {
				nodes.push(E('button', {
					type: 'button',
					'class': 'cp-chip-x',
					title: '移除',
					click: function() {
						self.cfg.global.vpn_only_dst4.splice(idx, 1);
						self.markDirty();
						self.renderVpnChips();
					}
				}, '×'));
			}
			return E('span', { 'class': 'cp-chip cp-mono' }, nodes);
		}));
	},

	openPinModal: function(idx) {
		var self = this;
		var isNew = idx === null;
		var specs = this.builtinPinSpecs();
		var existingKeys = {};
		this.cfg.pins.forEach(function(p, i) {
			if (i !== idx) existingKeys[self.detectPinServiceKey(p)] = true;
		});

		var defaultSvcKey = 'custom';
		if (isNew) {
			var order = ['tailscale', 'natpierce', 'easytier', 'zerotier'];
			for (var k = 0; k < order.length; k++) {
				if (!existingKeys[order[k]]) { defaultSvcKey = order[k]; break; }
			}
		} else {
			defaultSvcKey = this.detectPinServiceKey(this.cfg.pins[idx]);
		}

		var orig = isNew
			? { id: UI.genId('p'), name: '', enabled: '1', scope: 'output', match_type: 'fwmark', match_value: '', preferred_outlet: '', sticky_failover: '1', priority: this.allocPinPriority('output', 50, -1), inbound_udp_port: '' }
			: Object.assign({}, this.cfg.pins[idx]);

		var fEnabled = orig.enabled === '1';
		var fSticky = orig.sticky_failover !== '0';

		var serviceChoices = [
			['tailscale', specs.tailscale.label],
			['natpierce', specs.natpierce.label],
			['easytier', specs.easytier.label],
			['zerotier', specs.zerotier.label],
			['custom', '自定义规则']
		];
		var cService = UI.select(defaultSvcKey, serviceChoices);
		var autoNote = E('div', { 'class': 'cp-muted' });

		var cName = UI.textInput(orig.name, { placeholder: '服务或终端名称' });
		var nameRow = UI.field('规则名称', cName);

		var cScope = UI.select(orig.scope, [['output', '本机服务 (output)'], ['lan', '局域网转发 (lan)']]);
		var cMatchType = UI.select(orig.match_type, Copy.pinMatchTypes[orig.scope] || Copy.pinMatchTypes.output);
		var cMatchVal = UI.textInput(orig.match_value, { 'class': 'cp-mono', placeholder: '例如 6550 / 0x00080000/0x00ff0000 / 192.168.9.119' });
		var outletChoices = [['', '自动（首个健康出口）']].concat(this.cfg.outlets.map(function(o, oi) {
			var acc = self.findAccount(o.account);
			return [o.id, self.configOutletLabel(o, oi) + (acc ? (' · ' + (acc.label || acc.username) + ' ' + Copy.operatorLabel(acc.operator)) : '')];
		}));
		var cOutlet = UI.select(orig.preferred_outlet || '', outletChoices);
		var cPrio = UI.textInput(orig.priority || 100, { type: 'number', min: 1, max: 1000 });
		var cInPort = UI.textInput(orig.inbound_udp_port || '', { type: 'number', min: 1, max: 65535, placeholder: '可选，仅本机服务' });
		var inPortRow = UI.field('活跃口入站 UDP 端口', cInPort, '可选：仅在当前活跃出口放行该本机监听端口。');
		var errNode = E('div', { 'class': 'cp-field-error' });

		function syncScope(keepType) {
			var list = Copy.pinMatchTypes[cScope.value] || Copy.pinMatchTypes.output;
			var cur = keepType && list.some(function(x) { return x[0] === keepType; }) ? keepType : list[0][0];
			cMatchType.replaceChildren.apply(cMatchType, list.map(function(c) {
				return E('option', { value: c[0], selected: c[0] === cur ? '' : null }, c[1]);
			}));
			inPortRow.style.display = cScope.value === 'output' ? '' : 'none';
		}
		cScope.addEventListener('change', function() { syncScope(null); });

		var advSummary = E('summary', {}, '高级匹配参数');
		var advFold = E('details', { 'class': 'cp-fold' }, [
			advSummary,
			E('div', { 'class': 'cp-fold-body' }, [
				E('div', { 'class': 'cp-form' }, [
					UI.field('作用域', cScope),
					UI.field('匹配类型', cMatchType),
					UI.field('匹配值', cMatchVal),
					UI.field('优先级', cPrio, '1–1000 整数，越小越优先；同作用域下不可重复。'),
					inPortRow
				])
			])
		]);

		function applyService(key, isInit) {
			var sp = specs[key];
			if (sp) {
				nameRow.style.display = 'none';
				cName.value = sp.name;
				cScope.value = sp.scope;
				syncScope(sp.match_type);
				cMatchVal.value = sp.match_value;
				cInPort.value = sp.inbound_udp_port;
				if (!isInit || isNew) {
					cPrio.value = String(self.allocPinPriority(sp.scope, sp.priority, isNew ? -1 : idx));
				}
				autoNote.textContent = '脚本将自动配置：' + sp.summary;
				advSummary.textContent = '高级匹配参数（已自动配置）';
				advFold.removeAttribute('open');
			} else {
				nameRow.style.display = '';
				syncScope(isInit ? orig.match_type : null);
				autoNote.textContent = '手动指定本机进程/标记或局域网设备与网段。';
				advSummary.textContent = '高级匹配参数';
				advFold.setAttribute('open', '');
			}
		}

		cService.addEventListener('change', function() { applyService(cService.value, false); });
		applyService(defaultSvcKey, true);

		ui.showModal(isNew ? '新增固定出口规则' : '编辑固定出口规则', [
			E('div', { 'class': 'cp-app' }, [
				E('div', { 'class': 'cp-form' }, [
					UI.field('启用规则', UI.toggle(fEnabled, function(v) { fEnabled = v; })),
					UI.field('选择服务', [cService, autoNote]),
					nameRow,
					UI.field('绑定出口', cOutlet, '仅需选定出口（或保持自动），其余参数由脚本自动维护。'),
					UI.field('粘性故障切换', UI.toggle(fSticky, function(v) { fSticky = v; }, '主口恢复时保持当前出口（避免二次跳 IP）')),
					advFold,
					errNode
				])
			]),
			E('div', { 'class': 'right', style: 'margin-top:16px;display:flex;justify-content:flex-end;gap:8px' }, [
				UI.btn('取消', ui.hideModal),
				UI.btn('确定', function() {
					var svcKey = cService.value;
					var sp = specs[svcKey];
					var name = sp ? sp.name : cName.value.trim();
					var scope = cScope.value;
					var mtype = cMatchType.value;
					var mval = cMatchVal.value.trim();
					var prio = Number(cPrio.value);
					var inPort = cInPort.value.trim();

					if (!name) { errNode.textContent = '请填写规则名称。'; return; }
					if (!mval) { errNode.textContent = '请填写匹配值。'; return; }
					if (mtype === 'fwmark' && !validFwmark(mval)) { errNode.textContent = 'fwmark 须为低 24 位十六进制 值/掩码（如 0x00080000/0x00ff0000），且值须落在掩码内。'; return; }
					if (mtype === 'src_ip' && !validIpv4(mval)) { errNode.textContent = '局域网源 IP 格式无效。'; return; }
					if (mtype === 'dst_cidr' && !validCidr4(mval)) { errNode.textContent = '目标网段须为合法 IPv4 CIDR。'; return; }
					if (mtype === 'dst_port' && !validDstPort(mval)) { errNode.textContent = '目标端口须为 tcp:端口 或 udp:端口（1–65535）。'; return; }
					if (mtype === 'udp_sport' && (!/^\d+$/.test(mval) || Number(mval) < 1 || Number(mval) > 65535)) {
						errNode.textContent = '源 UDP 端口须为 1–65535 的整数。'; return;
					}
					if ((mtype === 'skgid' || mtype === 'skuid') && (!/^\d+$/.test(mval) || Number(mval) < 0 || Number(mval) > 4294967294)) {
						errNode.textContent = 'UID / GID 须为合法非负整数。'; return;
					}
					if (!Number.isInteger(prio) || prio < 1 || prio > 1000) { errNode.textContent = '优先级须为 1–1000 的整数。'; return; }
					if (self.cfg.pins.some(function(p, pi) { return pi !== idx && p.scope === scope && Number(p.priority) === prio; })) {
						errNode.textContent = Copy.error('duplicate_pin_priority'); return;
					}
					if (scope === 'output' && inPort && (!/^\d+$/.test(inPort) || Number(inPort) < 1 || Number(inPort) > 65535)) {
						errNode.textContent = '入站 UDP 端口须为 1–65535 的整数。'; return;
					}

					var nextId = orig.id;
					if (isNew && sp && !self.cfg.pins.some(function(p) { return p.id === sp.id; })) {
						nextId = sp.id;
					}
					var next = Object.assign(orig, {
						id: nextId,
						name: name,
						enabled: fEnabled ? '1' : '0',
						scope: scope,
						match_type: mtype,
						match_value: mval,
						preferred_outlet: cOutlet.value,
						sticky_failover: fSticky ? '1' : '0',
						priority: prio,
						inbound_udp_port: scope === 'output' ? inPort : ''
					});
					if (isNew) self.cfg.pins.push(next);
					else self.cfg.pins[idx] = next;
					self.markDirty();
					self.renderPinsTable();
					ui.hideModal();
				}, 'is-primary')
			])
		]);
	},

	/* 系统与诊断。硬件功能由固件管理，这里只允许设置故障清表策略。 */
	renderHardware: function() {
		var hnat = this.cap.hnat || {};
		function state(name, enabled) {
			return UI.tag(name + (enabled == null ? ' 未知' : enabled ? ' 已启用' : ' 未启用'), enabled ? 'ok' : 'muted');
		}
		this.capStrip.replaceChildren(
			state('MTK HNAT', hnat.enabled),
			state('硬件 HQoS', hnat.hqos_enabled),
			state('无线重连', this.cap.wireless_reconnect),
			state('Full Cone', this.cap.fullcone),
			state('conntrack', this.cap.conntrack)
		);
		this.hnatPath.textContent = hnat.debugfs || '未检测到 HNAT 调试接口';
	},

	buildSystemPane: function() {
		var self = this;
		this.capStrip = E('div', { 'class': 'cp-cap-strip' });
		this.hnatPath = E('span', { 'class': 'cp-mono cp-hnat-path' });
		this.flushToggle = UI.toggle(this.cfg.global.hnat_flush_on_failover === '1', function(v) {
			self.cfg.global.hnat_flush_on_failover = v ? '1' : '0';
			self.markDirty();
		}, '出口摘除时刷新 HNAT 硬件流表', this.readonly);
		var hardwareCard = UI.card('硬件加速与队列', [
			this.capStrip,
			E('div', { 'class': 'cp-form' }, [
				UI.field('故障切换', this.flushToggle, '仅在 HNAT 启用时生效，避免已有连接继续走故障出口。'),
				UI.field('HNAT 状态接口', this.hnatPath)
			])
		]);

		this.advInputs = {};
		var bindAdv = function(key, label, attrs, note) {
			var a = Object.assign({}, attrs || {}, self.readonly ? { disabled: '' } : {});
			var inp = UI.textInput(self.cfg.global[key], a);
			inp.addEventListener('change', function() {
				self.cfg.global[key] = (attrs && attrs.type === 'number') ? Number(inp.value) : inp.value.trim();
				self.markDirty();
			});
			self.advInputs[key] = inp;
			return UI.field(label, inp, note);
		};

		this.rebootToggle = UI.toggle(this.cfg.global.auto_reboot === '1', function(v) {
			self.cfg.global.auto_reboot = v ? '1' : '0';
			self.markDirty();
		}, '持续全网故障达到阈值后允许自动重启一次（默认关闭）', this.readonly);

		var accessCard = UI.card('故障检测', [
			E('div', { 'class': 'cp-form' }, [
				UI.fold('高级参数 · 探测与门户', [
					E('div', { 'class': 'cp-form' }, [
						bindAdv('ping_host', '主探测目标', { 'class': 'cp-mono' }, '公网 IPv4 地址。'),
						bindAdv('ping_fallback', '备用探测目标', { 'class': 'cp-mono' }, '留空禁用。'),
						bindAdv('ping_extra', '第三探测目标', { 'class': 'cp-mono' }, '留空禁用。'),
						bindAdv('tcp_probe_host', '非 DNS 对照目标', { 'class': 'cp-mono', placeholder: '可选 IPv4 (TCP 443)' }, '避免公共 DNS 统一受限时误判。'),
						bindAdv('interval', '稳态探测间隔 (秒)', { type: 'number', min: 2, max: 3600 }),
						bindAdv('ping_timeout', '探测超时 (秒)', { type: 'number', min: 1, max: 10 }),
						bindAdv('status_timeout', '门户状态超时 (秒)', { type: 'number', min: 1, max: 30 }),
						bindAdv('auth_timeout', '认证请求超时 (秒)', { type: 'number', min: 1, max: 60 }),
						bindAdv('retry_initial', '初始重试退避 (秒)', { type: 'number', min: 5, max: 3600 }),
						bindAdv('retry_max', '最大重试退避 (秒)', { type: 'number', min: 5, max: 3600 }),
						bindAdv('portal_status_url', '门户状态地址', { 'class': 'cp-mono' }),
						bindAdv('portal', '门户认证入口', { 'class': 'cp-mono' }),
						UI.field('共享故障重启', this.rebootToggle)
					])
				], false)
			])
		]);

		/* Diagnostics & Event Timeline */
		this.diagSummary = E('div', { 'class': 'cp-muted', style: 'margin-bottom:12px' }, '—');
		this.eventListNode = E('div', { 'class': 'cp-event-list' });
		this.eventFilterCtrl = UI.segmented([
			{ value: 'all', label: '全部' },
			{ value: 'error', label: '仅异常' },
			{ value: 'switch', label: '出口切换' },
			{ value: 'auth', label: '认证' }
		], 'all', function(v) {
			self.eventFilter = v;
			self.renderEvents(self.lastStatus);
		});

		var diagCard = UI.card('系统诊断与事件', [
			this.diagSummary,
			E('div', { style: 'margin-bottom:12px' }, [this.eventFilterCtrl]),
			E('div', { style: 'border:1px solid var(--cp-border);border-radius:var(--cp-radius-md);overflow:hidden' }, [this.eventListNode])
		], [
			UI.btn('导出脱敏诊断', function() { return self.exportDiagnostics(); }, 'is-sm')
		]);

		return E('div', { 'class': 'cp-pane' }, [hardwareCard, accessCard, diagCard]);
	},

	/* ==================== LIVE STATUS DIFF UPDATE ==================== */
	applyStatus: function(s) {
		this.lastStatus = s || {};
		var outlets = UI.array(s.outlets);
		var readyList = outlets.filter(function(o) { return o.online && o.forwarding_ready; });
		var outage = s.outage || {};
		var gen = s.generation || {};
		var audit = s.audit || {};

		/* Header Pill */
		if (!s.enabled) {
			this.headerPill.textContent = '已停用';
			this.headerPill.className = 'cp-pill is-muted';
		} else if (!s.running || s.stale) {
			this.headerPill.textContent = s.stale ? '状态过期' : '未运行';
			this.headerPill.className = 'cp-pill is-err';
		} else if (outage.shared_outage || outage.active) {
			this.headerPill.textContent = '共享断网保护';
			this.headerPill.className = 'cp-pill is-warn';
		} else if (readyList.length === outlets.length && outlets.length > 0) {
			this.headerPill.textContent = '运行中 · ' + readyList.length + '/' + outlets.length + ' 在线';
			this.headerPill.className = 'cp-pill is-ok';
		} else {
			this.headerPill.textContent = '部分降级 · ' + readyList.length + '/' + outlets.length + ' 在线';
			this.headerPill.className = 'cp-pill is-warn';
		}

		/* Conditional Banners (empty = hidden) */
		var banners = [];
		if (this.cap && this.cap.offload_conflict) {
			banners.push(E('div', { 'class': 'cp-banner is-err' }, Copy.error('offload_conflict')));
		}
		if (this.cap && !this.cap.ready && UI.array(this.cap.missing).length) {
			banners.push(E('div', { 'class': 'cp-banner is-err' }, '缺少必需组件：' + UI.array(this.cap.missing).join('、')));
		}
		if (s.running && !s.stale && (outage.shared_outage || outage.active)) {
			banners.push(E('div', { 'class': 'cp-banner is-warn' }, '上游共享中断（' + Math.floor(outage.outage_seconds || 0) + ' 秒）· 已冻结集中重拨，保留现有配置，等待恢复。'));
		}
		if (outage.operators && typeof outage.operators === 'object') {
			Object.keys(outage.operators).forEach(function(op) {
				var st = outage.operators[op];
				if (st && st.outage) {
					banners.push(E('div', { 'class': 'cp-banner is-warn' }, Copy.operatorLabel(op) + '全部出口异常（' + st.healthy + '/' + st.total + '），已自动隔离，其余运营商继续服务。'));
				}
			});
		}
		if (audit.drift) {
			banners.push(E('div', { 'class': 'cp-banner is-warn' }, '周期巡检发现底层规则漂移（' + Copy.cause(audit.code) + '），请检查外部防火墙或路由改动。'));
		}
		if (gen.exhausted || (typeof gen.used === 'number' && gen.used >= 200)) {
			banners.push(E('div', { 'class': 'cp-banner ' + (gen.exhausted ? 'is-err' : 'is-warn') }, '路由身份配额已使用 ' + gen.used + ' / ' + (gen.max || 255) + (gen.exhausted ? '（已耗尽，拒绝新身份分配）' : '，请关注上游 IP 频繁变更。')));
		}
		this.bannersNode.replaceChildren.apply(this.bannersNode, banners);

		/* 4 KPI Cards */
		var opCounts = {};
		var sumRx = 0, sumTx = 0;
		outlets.forEach(function(o) {
			if (o.online && o.forwarding_ready) {
				var op = o.operator || (this.findAccount(o.account) || {}).operator || 'other';
				opCounts[op] = (opCounts[op] || 0) + 1;
			}
			if (typeof o.rx_mbps === 'number') sumRx += o.rx_mbps;
			if (typeof o.tx_mbps === 'number') sumTx += o.tx_mbps;
		}, this);
		var opText = Object.keys(opCounts).map(function(k) { return Copy.operatorLabel(k) + ' ' + opCounts[k]; }).join(' · ') || '无活跃出口';

		this.kpiOutlets.value.textContent = readyList.length + ' / ' + outlets.length;
		this.kpiOutlets.sub.textContent = opText;
		this.kpiThroughput.value.textContent = '↓ ' + UI.formatMbps(sumRx) + ' Mbps';
		this.kpiThroughput.sub.textContent = '↑ ' + UI.formatMbps(sumTx) + ' Mbps';
		this.kpiPolicy.value.textContent = Copy.tcpModes[s.tcp_mode || this.cfg.global.tcp_mode] || 'TCP 轮询';
		var hnat = this.cap.hnat || {};
		this.kpiPolicy.sub.textContent = 'UDP 一致 · HNAT ' + (hnat.enabled == null ? '未知' : hnat.enabled ? '已启用' : '未启用');
		this.kpiHealth.value.textContent = audit.drift ? '巡检漂移' : (s.running && !s.stale ? '正常' : '未运行');
		this.kpiHealth.sub.textContent = '身份 ' + (gen.used != null ? gen.used : '—') + '/' + (gen.max || 255) + ' · 内存 ' + (s.memory_kb ? (Number(s.memory_kb) / 1024).toFixed(1) + ' MB' : '—');

		/* Zero-Jank In-Place Outlet Cards */
		if (!outlets.length) {
			this.outletEmpty.removeAttribute('hidden');
			this.outletGrid.replaceChildren();
		} else {
			this.outletEmpty.setAttribute('hidden', '');
			var activeIds = {};
			var self = this;
			outlets.forEach(function(o) {
				activeIds[o.id] = true;
				var card = self.ensureOutletCard(o.id);
				var ready = !!(o.online && o.forwarding_ready);
				var stInfo = Copy.stateInfo(o.state, ready);
				var cfgO = self.findOutlet(o.id) || {};
				var acc = self.findAccount(o.account || cfgO.account) || {};
				var dev = o.device || o.id;
				var op = o.operator || acc.operator;
				var accName = o.account_label || acc.label || acc.username || '—';
				var dlCap = Number(cfgO.download_mbps || o.download_mbps || 50);
				var ulCap = Number(cfgO.upload_mbps || o.upload_mbps || 80);
				var rx = typeof o.rx_mbps === 'number' ? o.rx_mbps : 0;
				var tx = typeof o.tx_mbps === 'number' ? o.tx_mbps : 0;
				var dlPct = Math.min(100, Math.round(rx / dlCap * 100));
				var ulPct = Math.min(100, Math.round(tx / ulCap * 100));

				card.el.className = 'cp-outlet-card' + (stInfo.tone === 'warn' ? ' is-warn' : stInfo.tone === 'err' ? ' is-err' : '');
				card.titleWrap.replaceChildren(
					E('span', { 'class': 'cp-mono' }, dev),
					E('span', {}, accName),
					renderOperatorIcon(op),
					renderCategoryIcon(o.category || cfgO.category)
				);
				card.statePill.textContent = stInfo.label;
				card.statePill.className = 'cp-pill is-' + stInfo.tone;

				card.dlText.textContent = '↓ ' + UI.formatMbps(rx) + ' / ' + dlCap + ' M';
				card.dlPct.textContent = dlPct + '%';
				card.dlFill.style.width = dlPct + '%';
				card.dlFill.className = 'cp-bar-fill' + (dlPct >= 85 ? ' is-hot' : '');

				card.ulText.textContent = '↑ ' + UI.formatMbps(tx) + ' / ' + ulCap + ' M';
				card.ulPct.textContent = ulPct + '%';
				card.ulFill.style.width = ulPct + '%';
				card.ulFill.className = 'cp-bar-fill is-up' + (ulPct >= 85 ? ' is-hot' : '');

				var metaNodes = [
					E('span', { 'class': 'cp-mono' }, o.ip || '无地址'),
					E('span', { 'class': 'cp-num' }, (typeof o.rtt_ms === 'number' && o.rtt_ms > 0) ? (o.rtt_ms.toFixed(1) + ' ms') : '—'),
					E('span', { 'class': 'cp-num' }, '占比 ' + Math.round((o.weight_share || 0) * 100) + '%')
				];
				// 仅使用运行态的关联信息，不能把尚未应用的草稿当作已连接。
				card.wifi.replaceChildren.apply(card.wifi, o.wifi ? UI.wifiStatus(o.wifi) : []);
				card.metaLeft.replaceChildren.apply(card.metaLeft, metaNodes);

				var kv = function(k, v, mono) {
					return E('div', { 'class': 'cp-kv' }, [
						E('span', { 'class': 'cp-kv-k' }, k),
						E('span', { 'class': mono ? 'cp-mono' : '' }, v)
					]);
				};
				card.detailBox.replaceChildren(
					kv('MAC', o.actual_mac || cfgO.mac || '—', true),
					kv('身份序号', o.generation != null ? ('#' + o.generation) : '—', true),
					kv('最近检测', UI.formatAgo(o.last_check_ts, s.now_ts), false),
					kv('状态说明', Copy.cause(o.code), false)
				);

				if (card.el.parentNode !== self.outletGrid) self.outletGrid.appendChild(card.el);
			});
			Object.keys(this.outletCardMap).forEach(function(id) {
				if (!activeIds[id]) {
					if (self.outletCardMap[id].el.parentNode) self.outletCardMap[id].el.parentNode.removeChild(self.outletCardMap[id].el);
					delete self.outletCardMap[id];
					delete self.expandedOutlets[id];
				}
			});
		}

		/* Sync Pin live active device + System diagnostics + Events */
		if (this.activeTab === 'routing') this.renderPinsTable();
		this.diagSummary.textContent = [
			'后端版本 ' + (s.version || this.version),
			'规则校验：' + (audit.drift ? '存在漂移' : '一致'),
			'NAT：' + (this.cap.fullcone ? 'Full Cone' : '标准 Masquerade'),
			'身份配额：' + (gen.used != null ? gen.used : '—') + ' / ' + (gen.max || 255),
			'守护内存：' + (s.memory_kb ? (Number(s.memory_kb) / 1024).toFixed(1) + ' MB' : '—')
		].join(' · ');
		this.renderEvents(s);
	},

	renderEvents: function(s) {
		var events = UI.array(s && s.events).slice().reverse();
		var filter = this.eventFilter;
		var filtered = events.filter(function(ev) {
			if (filter === 'all') return true;
			if (filter === 'error') return ev.level === 'warn' || ev.level === 'error' || /fail|err|outage|reject|unreach|drift|conflict/.test(ev.code || '');
			if (filter === 'switch') return ev.category === 'switch' || /online|down|suspect|pin_failover|outage/.test(ev.code || '');
			if (filter === 'auth') return ev.category === 'auth' || /auth|portal|login|credential/.test(ev.code || '');
			return true;
		}).slice(0, 40);

		if (!filtered.length) {
			this.eventListNode.replaceChildren(E('div', { 'class': 'cp-empty' }, '暂无匹配事件记录'));
			return;
		}
		var self = this;
		var rows = filtered.map(function(ev) {
			var cls = 'cp-event-row' + (ev.level === 'error' ? ' is-error' : ev.level === 'warn' ? ' is-warn' : '');
			var msg = Copy.cause(ev.code);
			if (ev.control_outlet) msg += ' · 对照 ' + self.outletDeviceLabel(ev.control_outlet);
			if (ev.detail) msg += ' · ' + ev.detail;
			var outletLabel = (!ev.outlet || ev.outlet === 'service') ? '全局' : self.outletDeviceLabel(ev.outlet);
			return E('div', { 'class': cls }, [
				E('span', { 'class': 'cp-mono cp-muted' }, UI.formatTime(ev.ts, ev.time)),
				E('span', { 'class': 'cp-mono' }, outletLabel),
				E('span', {}, msg)
			]);
		});
		this.eventListNode.replaceChildren.apply(this.eventListNode, rows);
	},

	refreshConfigViews: function() {
		this.renderHardware();
		this.renderOutletsTable();
		this.renderAccountsTable();
		this.renderPinsTable();
		this.renderVpnChips();
		if (this.hqos && this.hqos.syncOutlets) this.hqos.syncOutlets();
	},

	/* ==================== ACTIONS & LUCI SAVE HOOKS ==================== */
	refreshStatus: function() {
		var self = this;
		return api.status().then(check).then(function(s) {
			if (s.hnat && (!self.cap.hnat || s.hnat.enabled !== self.cap.hnat.enabled ||
				s.hnat.hqos_enabled !== self.cap.hnat.hqos_enabled)) {
				self.cap.hnat = s.hnat;
				self.renderHardware();
			}
			self.applyStatus(s);
			return s;
		}).catch(function() {
			if (self.lastStatus) {
				self.applyStatus(Object.assign({}, self.lastStatus, { running: false, stale: true }));
			}
		});
	},

	doRelogin: function(target) {
		return api.relogin(target).then(check).then(function() {
			notifyOk(target === 'all' ? '已触发全部出口重新登录。' : '已触发该出口重新登录。');
		}).catch(notifyError);
	},

	// 预览与暂存共用校验和序列化，切换模式时只过滤请求，不破坏草稿。
	configRequest: function(method) {
		var cfg = this.cfg;
		var wireless = cfg.global.mode === 'wireless';
		if (wireless && cfg.outlets.length > 2) return Promise.reject(new Error(Copy.error('outlet_limit')));
		if (wireless) {
			for (var i = 0; i < cfg.outlets.length; i++) {
				var o = cfg.outlets[i];
				var problem = wifiError(o, cfg.outlets);
				if (problem) return Promise.reject(new Error(this.configOutletLabel(o, i) + ' · ' + Copy.error(problem)));
			}
		}
		var request = Object.assign({}, cfg, {
			global: Object.assign({}, cfg.global, wireless ? { parent: '' } : {}),
			outlets: cfg.outlets.map(function(o) {
				var item = Object.assign({}, o);
				delete item.key_set;
				if (!wireless || item.encryption === 'none' || !item.key) delete item.key;
				if (!wireless) {
					delete item.radio;
					delete item.ssid;
					delete item.bssid;
					delete item.encryption;
				}
				return item;
			})
		});
		return method(JSON.stringify(request)).then(check);
	},

	showPreview: function() {
		return this.configRequest(api.plan).then(function(res) {
			var changes = UI.array(res.changes);
			var warnings = UI.array(res.warnings);
			ui.showModal('预览网络、无线与防火墙变更', [
				E('p', {}, changes.length ? ('预计变更 ' + changes.length + ' 项系统配置。') : '当前配置与系统运行态一致，无底层网络变更。'),
				warnings.length ? E('ul', { 'class': 'cp-muted', style: 'padding-left:18px;margin:0 0 10px' }, warnings.map(function(w) { return E('li', {}, Copy.warning(w)); })) : '',
				changes.length ? E('pre', { 'class': 'cp-pre' }, [document.createTextNode(JSON.stringify(changes, function(k, v) {
					return k === 'key' || k === 'password' ? '[redacted]' : v;
				}, 2))]) : '',
				E('div', { 'class': 'right', style: 'margin-top:14px' }, [UI.btn('关闭', ui.hideModal)])
			]);
		}).catch(notifyError);
	},

	exportDiagnostics: function() {
		return api.diagnostics().then(check).then(function(res) {
			var url = URL.createObjectURL(new Blob([JSON.stringify(res, null, 2)], { type: 'application/json' }));
			E('a', { href: url, download: 'campus-portal-diagnostics.json' }).click();
			URL.revokeObjectURL(url);
		}).catch(notifyError);
	},

	syncGlobalControls: function() {
		if (this.enableToggle && this.enableToggle._setChecked) this.enableToggle._setChecked(this.cfg.global.enabled === '1');
		if (this.rebootToggle && this.rebootToggle._setChecked) this.rebootToggle._setChecked(this.cfg.global.auto_reboot === '1');
		var parent = this.cfg.global.parent || '';
		var parents = Object.keys(this.cap.parents || {});
		if (parent && parents.indexOf(parent) < 0) parents.unshift(parent);
		this.cParent.replaceChildren.apply(this.cParent, [E('option', { value: '' }, '请选择有线上游')].concat(
			parents.map(function(name) { return E('option', { value: name }, name); })
		));
		this.cParent.value = parent;
		if (this.advInputs) {
			var self = this;
			Object.keys(this.advInputs).forEach(function(k) {
				self.advInputs[k].value = self.cfg.global[k] == null ? '' : String(self.cfg.global[k]);
			});
		}
		if (this.tcpModeCtrl && this.tcpModeCtrl._setValue) this.tcpModeCtrl._setValue(this.cfg.global.tcp_mode);
		this.flushToggle._setChecked(this.cfg.global.hnat_flush_on_failover === '1');
	},

	// 暂存主配置到 LuCI 会话；prepare_wireless 仅在「保存并应用」时主动退租。
	stageMainConfig: function(applying) {
		var self = this;
		if (!this.cfg) return Promise.reject(new Error(Copy.error('wireless_reloading')));
		return this.configRequest(function(config) {
			return api.stage(config, applying === true ? '1' : '0');
		}).then(function(res) {
			if (!res.config) throw new Error('暂存响应不完整，请刷新页面核对。');
			if (res.wireless_changed) {
				ui.addNotification(null, E('p', {}, '应用无线变更将短暂重启 Wi-Fi（约 10–15 秒），无线设备重连后页面会自动恢复'), 'warning');
			}
			self.cfg = normalizeConfig(res.config);
			self.clearDirty();
			self.refreshConfigViews();
			self.syncGlobalControls();
			if (UI.array(res.conflicts).length) {
				ui.addNotification(null, E('p', {}, '已保留外部修改的流量卸载项，请核对配置。'), 'warning');
			}
			return ui.changes.init();
		}).catch(function(err) {
			if (err && err.code === 'account_incomplete') {
				var missing = [];
				self.cfg.outlets.forEach(function(o, idx) {
					if (o.enabled !== '1') return;
					var a = self.findAccount(o.account);
					var fields = [];
					if (!a) fields.push('关联账号');
					else {
						if (!a.username) fields.push('账号');
						if (!a.operator) fields.push('运营商');
						if (!a.password && !a.password_set) fields.push('密码');
					}
					if (fields.length) missing.push(self.configOutletLabel(o, idx) + ' 缺少' + fields.join('、'));
				});
				if (missing.length) err.message = missing.join('；') + '。请补齐账号信息，或先停用对应出口。';
			}
			notifyError(err);
			if (err && typeof err === 'object') err._notified = true;
			throw err;
		});
	},

	// 统一底部「保存并应用」：仅改流控时走独立 hqos_save，不触发 stage / 无线重载。
	handleSaveApply: function(ev, mode) {
		var self = this;
		var hqosDirty = !!(this.hqos && typeof this.hqos.isDirty === 'function' && this.hqos.isDirty());
		var mainDirty = !!this.dirty;

		if (!mainDirty && hqosDirty) {
			var onlyCheck = this.hqos.validate(function() { self.switchTab('hqos'); });
			if (!onlyCheck.ok) return Promise.resolve();
			return this.hqos.apply({ payload: onlyCheck.payload }).then(function(ok) {
				if (ok) notifyOk('流控与出口容量已保存并应用（未重载无线）。');
			}).catch(function(err) {
				notifyError(err);
				throw err;
			});
		}

		if (mainDirty && hqosDirty) {
			var prep = this.hqos.validate(function() { self.switchTab('hqos'); });
			if (!prep.ok) return Promise.resolve();
			this.mergeOutletCapacities(prep.capacities);
			// plan 只校验。流控成功后再暂存一次并准备退租，失败时保留无线租约和草稿。
			return this.configRequest(api.plan).then(function() {
				return self.hqos.apply({ payload: prep.payload, skipCapacities: true });
			}).then(function(ok) {
				if (!ok) throw new Error('流控未应用，主配置仍保留在草稿中。');
				return self.stageMainConfig(true);
			}).then(function() {
				return ui.changes.apply(mode == '0');
			}).catch(function(err) {
				if (!err || !err._notified) notifyError(err);
				throw err;
			});
		}

		return this.stageMainConfig(true).then(function() {
			return ui.changes.apply(mode == '0');
		});
	},

	// 统一底部「保存」：主配置走 LuCI stage 暂存；流控走独立安全会话校验并即时生效。
	handleSave: function(ev) {
		var self = this;
		var hqosDirty = !!(this.hqos && typeof this.hqos.isDirty === 'function' && this.hqos.isDirty());
		var mainDirty = !!this.dirty;

		if (!mainDirty && hqosDirty) {
			var onlyCheck = this.hqos.validate(function() { self.switchTab('hqos'); });
			if (!onlyCheck.ok) return Promise.resolve();
			return this.hqos.apply({ payload: onlyCheck.payload }).then(function(ok) {
				if (ok) notifyOk('流控与出口容量已校验并应用（流控走独立会话即时生效，不重载无线）。');
			}).catch(function(err) {
				notifyError(err);
				throw err;
			});
		}

		if (mainDirty && hqosDirty) {
			var prep = this.hqos.validate(function() { self.switchTab('hqos'); });
			if (!prep.ok) return Promise.resolve();
			this.mergeOutletCapacities(prep.capacities);
			return this.stageMainConfig(false).then(function() {
				return self.hqos.apply({ payload: prep.payload, skipCapacities: true });
			}).then(function(ok) {
				if (ok) notifyOk('主配置已暂存（请点击「保存并应用」生效）；流控设置已独立校验并应用。');
			}).catch(function(err) {
				if (!err || !err._notified) notifyError(err);
				throw err;
			});
		}

		return this.stageMainConfig(false);
	},

	handleReset: function() {
		var self = this;
		if (!this.cfg) return;
		var tasks = [api.config().then(check)];
		if (this.hqos && typeof this.hqos.reset === 'function') tasks.push(this.hqos.reset());
		return Promise.all(tasks).then(function(results) {
			var res = results[0];
			self.cfg = normalizeConfig(res.config);
			if (res.capabilities) self.cap = res.capabilities;
			self.clearDirty();
			self.refreshConfigViews();
			self.syncGlobalControls();
			self.applyStatus(self.lastStatus);
			notifyOk('已还原为当前保存的配置。');
		}).catch(notifyError);
	}
});
