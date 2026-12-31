'use strict';
'require baseclass';
'require ui';
'require campus-portal.copy as Copy';

/* 校园网双模接入的通用界面组件（对齐 OpenWrt/ImmortalWrt 25.12 LuCI cbi-* 规范）。 */

function pad2(n) { return n < 10 ? '0' + n : String(n); }

function choices(labels) {
	return Object.keys(labels).map(function(k) { return [k, labels[k]]; });
}

function radioMetrics(wifi) {
	var channel = Number(wifi.channel) > 0 ? wifi.channel : '—';
	var signal = typeof wifi.signal === 'number' && wifi.signal !== 0 ? wifi.signal + ' dBm' : '—';
	return '信道 ' + channel + ' · ' + signal;
}

// 兼容旧样式缩写，统一映射为原生 LuCI cbi-button 类名。
function mapButtonClasses(variant) {
	var out = ['cbi-button'];
	if (!variant) return out.join(' ');
	var map = {
		'is-primary': 'cbi-button-apply',
		'is-danger': 'cbi-button-remove',
		'is-ghost': 'cbi-button-neutral',
		'is-sm': 'cp-btn-sm'
	};
	String(variant).trim().split(/\s+/).forEach(function(tok) {
		if (!tok) return;
		var mapped = map[tok] || tok;
		if (out.indexOf(mapped) < 0) out.push(mapped);
	});
	return out.join(' ');
}

return baseclass.extend({
	// 热点名称来自附近的无线设备，只按文本展示。
	ssidLabel: function(ssid, fallback) {
		var node = E('bdi', { 'class': 'cp-ssid' });
		node.textContent = ssid || fallback || '—';
		node.title = node.textContent;
		return node;
	},

	wifiStatus: function(wifi) {
		var nodes = [
			this.tag(wifi.associated ? '已关联' : '未关联', wifi.associated ? 'ok' : 'warn'),
			this.ssidLabel(wifi.ssid),
			E('span', { 'class': 'cp-num' }, radioMetrics(wifi)),
			E('span', { 'class': 'cp-mono' }, 'BSSID ' + (wifi.bssid || '—')),
			this.tag(wifi.locked ? '已锁定' : '未锁定', wifi.locked ? 'accent' : 'muted')
		];
		if (wifi.retry_in > 0) nodes.push(this.tag(Math.ceil(wifi.retry_in) + ' 秒后重试', 'warn'));
		return nodes;
	},

	// 编辑仅操作弹窗内的草稿。选择热点后仍可清空 BSSID，改回同名漫游。
	wifiEditor: function(orig, available, scan) {
		var self = this;
		var radios = choices(Copy.radios).map(function(item) {
			if (available.indexOf(item[0]) < 0) item[1] += '（未检测到）';
			return item;
		});
		var radio = this.select(orig.radio, radios);
		var ssid = this.textInput(orig.ssid, { placeholder: '手动输入或扫描选择', autocomplete: 'off' });
		var bssid = this.textInput(orig.bssid, { 'class': 'cp-mono', placeholder: '可留空' });
		var methods = choices(Copy.encryptions);
		if (orig.encryption && !Object.prototype.hasOwnProperty.call(Copy.encryptions, orig.encryption)) {
			methods.unshift(['', '请选择加密方式']);
		}
		var encryption = this.select(orig.encryption || 'none', methods);
		var key = this.textInput('', { type: 'password', autocomplete: 'new-password' });
		var keyRow = this.field('Wi-Fi 密码', key);
		var results = E('div', { 'class': 'cp-scan-results', 'aria-live': 'polite' });

		// 不把已有密码回填到 DOM。仅允许同一 SSID 的加密网络沿用原密码。
		function canReuse() {
			return ssid.value === orig.ssid && orig.encryption !== 'none' && !!(orig.key_set || orig.key);
		}
		function syncKey() {
			keyRow.hidden = encryption.value === 'none';
			key.disabled = keyRow.hidden;
			if (key.disabled) key.value = '';
			key.placeholder = canReuse() ? '已设置，留空保持不变' : '请输入 Wi-Fi 密码';
		}
		ssid.addEventListener('input', function() {
			key.value = '';
			syncKey();
		});
		encryption.addEventListener('change', syncKey);
		syncKey();

		function hotspot(ap) {
			var supported = typeof ap.encryption === 'string' && Object.prototype.hasOwnProperty.call(Copy.encryptions, ap.encryption);
			return E('button', {
				type: 'button', 'class': 'cp-hotspot', disabled: supported ? null : '',
				click: function() {
					if (ssid.value !== ap.ssid) key.value = '';
					ssid.value = ap.ssid || '';
					bssid.value = ap.bssid || '';
					encryption.value = ap.encryption;
					syncKey();
					results.replaceChildren();
					if (!ssid.value) ssid.focus();
					else if (!key.disabled && !canReuse()) key.focus();
				}
			}, [
				self.ssidLabel(ap.ssid, '隐藏网络（需手填 SSID）'),
				self.tag(supported ? Copy.encryptions[ap.encryption] : '不支持的加密方式', supported ? 'muted' : 'warn'),
				E('span', { 'class': 'cp-mono', title: ap.bssid || '' }, ap.bssid || '—'),
				E('span', {}, radioMetrics(ap))
			]);
		}

		// 扫描期间锁定射频，避免把上一个频段的结果填入当前出口；遇到无线重载时自动重试一次。
		var scanButton = this.btn('扫描热点', function() {
			radio.disabled = true;
			results.textContent = '正在扫描…';
			return scan(radio.value).catch(function(err) {
				if (err.code !== 'wireless_reloading') throw err;
				results.textContent = '无线正在启动中，3 秒后自动重试…';
				return new Promise(function(resolve) { window.setTimeout(resolve, 3000); }).then(function() {
					if (!results.isConnected) return null;
					results.textContent = '正在重新扫描…';
					return scan(radio.value);
				});
			}).then(function(res) {
				if (!res) return;
				if (!res.results) throw new Error(Copy.error('scan_failed'));
				var aps = self.array(res.results);
				if (!aps.length) results.textContent = '未发现热点，可重试或手动填写。';
				else results.replaceChildren.apply(results, aps.map(hotspot));
			}).catch(function(err) {
				results.textContent = Copy.error(err.code, Copy.error('scan_failed'));
			}).finally(function() { radio.disabled = false; });
		}, 'cbi-button-action');
		function syncRadio() {
			scanButton.disabled = available.indexOf(radio.value) < 0;
			results.textContent = scanButton.disabled ? Copy.error('wireless_unavailable') : '';
		}
		radio.addEventListener('change', function() {
			// 锁定地址属于原频段，切换后需重新扫描或手填。
			bssid.value = '';
			syncRadio();
		});
		syncRadio();

		return {
			el: E('div', { 'class': 'cp-wifi-editor' }, [
				self.field('无线频段', E('div', { 'class': 'cp-field-inline' }, [radio, scanButton])),
				// 列表独占弹窗宽度，给长 SSID 留出可读空间。
				results,
				self.field('网络名称 (SSID)', ssid),
				self.field('锁定 BSSID', bssid, '扫描选择后自动锁定，留空允许同名热点间漫游。'),
				self.field('加密方式', encryption),
				keyRow
			]),
			read: function() {
				var fields = {
					radio: radio.value, ssid: ssid.value, bssid: bssid.value.trim().toLowerCase(),
					encryption: encryption.value, key_set: false
				};
				if (encryption.value !== 'none') {
					fields.key_set = canReuse() && !!orig.key_set;
					fields.key = key.value || (canReuse() ? orig.key : undefined);
				}
				return fields;
			}
		};
	},

	array: function(v) {
		if (Array.isArray(v)) return v;
		if (!v || typeof v !== 'object') return [];
		return Object.keys(v).map(function(k) { return v[k]; });
	},

	genId: function(prefix) {
		return prefix + Date.now().toString(36) + Math.floor(Math.random() * 1296).toString(36);
	},

	genLocalMac: function() {
		var bytes = new Uint8Array(6);
		if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
			crypto.getRandomValues(bytes);
		} else {
			for (var i = 0; i < 6; i++) bytes[i] = Math.floor(Math.random() * 256);
		}
		bytes[0] = (bytes[0] & 0xfc) | 0x02;
		return Array.prototype.map.call(bytes, function(b) {
			return ('0' + b.toString(16)).slice(-2);
		}).join(':');
	},

	formatTime: function(ts, fallbackUptime) {
		if (typeof ts === 'number' && ts > 1000000000) {
			var d = new Date(ts * 1000);
			return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
		}
		if (typeof fallbackUptime === 'number') {
			return Math.floor(fallbackUptime) + 's';
		}
		return '—';
	},

	formatAgo: function(ts, nowTs) {
		if (typeof ts !== 'number' || typeof nowTs !== 'number' || ts <= 0) return '—';
		var diff = Math.max(0, Math.floor(nowTs - ts));
		if (diff < 60) return diff + ' 秒前';
		if (diff < 3600) return Math.floor(diff / 60) + ' 分钟前';
		return Math.floor(diff / 3600) + ' 小时前';
	},

	formatMbps: function(v) {
		if (typeof v !== 'number' || isNaN(v)) return '0.0';
		return v >= 100 ? v.toFixed(0) : v.toFixed(1);
	},

	pill: function(text, tone) {
		return E('span', { 'class': 'cp-pill is-' + (tone || 'muted') }, text);
	},

	tag: function(text, tone) {
		return E('span', { 'class': 'cp-tag' + (tone ? ' is-' + tone : '') }, text);
	},

	categoryIcon: function(cat) {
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
		svg.setAttribute('aria-hidden', 'true');

		var isMobile = cat === 'mobile';
		if (isMobile) {
			var phone = document.createElementNS(ns, 'rect');
			phone.setAttribute('x', '4');
			phone.setAttribute('y', '1.75');
			phone.setAttribute('width', '8');
			phone.setAttribute('height', '12.5');
			phone.setAttribute('rx', '2.2');
			var bar = document.createElementNS(ns, 'line');
			bar.setAttribute('x1', '7');
			bar.setAttribute('y1', '11.6');
			bar.setAttribute('x2', '9');
			bar.setAttribute('y2', '11.6');
			svg.appendChild(phone);
			svg.appendChild(bar);
		} else {
			var screen = document.createElementNS(ns, 'rect');
			screen.setAttribute('x', '1.75');
			screen.setAttribute('y', '2.5');
			screen.setAttribute('width', '12.5');
			screen.setAttribute('height', '8.25');
			screen.setAttribute('rx', '2');
			var stand = document.createElementNS(ns, 'path');
			stand.setAttribute('d', 'M5.5 13.5h5M8 10.75v2.75');
			svg.appendChild(screen);
			svg.appendChild(stand);
		}
		var tip = isMobile ? '移动终端' : '电脑终端';
		var cls = 'cp-icon-badge ' + (isMobile ? 'is-cat-mobile' : 'is-cat-computer');
		return E('span', { 'class': cls, title: tip, 'aria-label': tip }, [svg]);
	},

	operatorIcon: function(op) {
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
	},

	// 原生 LuCI 按钮：支持直接传 cbi-button-* 类名，自动兼容历史 variant。
	btn: function(label, onClick, variant, attrs) {
		var extra = attrs && attrs['class'] ? (' ' + attrs['class']) : '';
		var a = Object.assign({ type: 'button' }, attrs || {});
		a['class'] = mapButtonClasses(variant) + extra;
		if (typeof onClick === 'function') {
			a.click = ui.createHandlerFn(null, onClick);
		}
		return E('button', a, label);
	},

	// 原生 LuCI 复选框结构（.cbi-checkbox），自动随 Argon / Bootstrap 主题渲染。
	toggle: function(checked, onChange, labelText, disabled) {
		var id = this.genId('cp_chk_');
		var input = E('input', { id: id, type: 'checkbox', disabled: disabled ? '' : null });
		input.checked = !!checked;
		if (typeof onChange === 'function') {
			input.addEventListener('change', function() { onChange(input.checked); });
		}
		var box = E('span', { 'class': 'cbi-checkbox' }, [input, E('label', { 'for': id })]);
		var nodes = [box];
		if (labelText) nodes.push(E('label', { 'for': id, 'class': 'cp-check-text' }, labelText));
		var el = E('span', { 'class': 'cp-check' + (disabled ? ' is-disabled' : '') }, nodes);
		el._setChecked = function(v) { input.checked = !!v; };
		return el;
	},

	// 分段选择器：直接使用原生 cbi-button 按钮组，自动跟随当前主题主色。
	segmented: function(options, currentValue, onChange, allDisabled) {
		var wrap = E('div', { 'class': 'cp-seg', role: 'radiogroup' });
		var buttons = [];

		function update(val) {
			buttons.forEach(function(item) {
				var active = String(item.value) === String(val);
				item.el.className = 'cbi-button cp-btn-sm ' + (active ? 'cbi-button-apply is-active' : 'cbi-button-neutral');
				item.el.setAttribute('aria-checked', active ? 'true' : 'false');
			});
		}

		options.forEach(function(opt) {
			var isOff = !!(allDisabled || opt.disabled);
			var b = E('button', {
				type: 'button',
				'class': 'cbi-button cp-btn-sm cbi-button-neutral',
				role: 'radio',
				title: opt.disabledReason || '',
				disabled: isOff ? '' : null,
				click: function() {
					if (isOff) return;
					update(opt.value);
					if (typeof onChange === 'function') onChange(opt.value);
				}
			}, opt.label);
			buttons.push({ value: opt.value, el: b });
			wrap.appendChild(b);
		});

		update(currentValue);
		wrap._setValue = update;
		return wrap;
	},

	// 原生 LuCI 表单行：.cbi-value > .cbi-value-title + .cbi-value-field (+ .cbi-value-description)。
	field: function(label, control, note) {
		var ctrlNodes = Array.isArray(control) ? control.slice() : [control];
		var fieldChildren = [E('div', { 'class': 'cp-ctrl-stack' }, ctrlNodes)];
		if (note) fieldChildren.push(E('div', { 'class': 'cbi-value-description' }, note));
		return E('div', { 'class': 'cbi-value' }, [
			E('label', { 'class': 'cbi-value-title' }, label),
			E('div', { 'class': 'cbi-value-field' }, fieldChildren)
		]);
	},

	textInput: function(value, attrs) {
		var a = Object.assign({
			type: 'text',
			value: value == null ? '' : String(value)
		}, attrs || {});
		a['class'] = a['class'] ? ('cbi-input-text ' + a['class']) : 'cbi-input-text';
		return E('input', a);
	},

	select: function(value, choices, attrs) {
		var a = Object.assign({}, attrs || {});
		a['class'] = a['class'] ? ('cbi-input-select ' + a['class']) : 'cbi-input-select';
		return E('select', a, choices.map(function(c) {
			return E('option', {
				value: c[0],
				selected: String(c[0]) === String(value) ? '' : null
			}, c[1]);
		}));
	},

	// 原生 LuCI 表格结构（table.table.cbi-section-table + tr.tr.table-titles）。
	table: function(headers, tbody) {
		return E('div', { 'class': 'cp-table-wrap' }, [
			E('table', { 'class': 'table cbi-section-table' }, [
				E('thead', {}, [
					E('tr', { 'class': 'tr table-titles' }, headers.map(function(h) {
						return E('th', { 'class': 'th' }, h);
					}))
				]),
				tbody
			])
		]);
	},

	fold: function(title, bodyNodes, open) {
		var attrs = { 'class': 'cp-fold' };
		if (open) attrs.open = '';
		return E('details', attrs, [
			E('summary', {}, title),
			E('div', { 'class': 'cp-fold-body' }, bodyNodes)
		]);
	},

	// 原生 LuCI 区块容器（.cbi-section + h3 + .cbi-section-node）。
	card: function(title, bodyNodes, headRight, flush) {
		var head = headRight
			? E('div', { 'class': 'cp-section-head' }, [
				E('h3', {}, title),
				E('div', { 'class': 'cp-row-actions' }, Array.isArray(headRight) ? headRight : [headRight])
			])
			: E('h3', {}, title);
		return E('div', { 'class': 'cbi-section cp-section' }, [
			head,
			E('div', { 'class': 'cbi-section-node' + (flush ? ' cp-flush' : '') }, bodyNodes)
		]);
	},

	kpi: function(label, valueText, subText) {
		var valNode = E('div', { 'class': 'cp-kpi-value cp-num' }, valueText || '—');
		var subNode = E('div', { 'class': 'cp-kpi-sub' }, subText || '');
		var el = E('div', { 'class': 'cp-kpi' }, [
			E('div', { 'class': 'cp-kpi-label' }, label),
			valNode,
			subNode
		]);
		return { el: el, value: valNode, sub: subNode };
	}
});
