'use strict';
'require baseclass';
'require ui';

/* Tailscale 通用界面组件与格式化工具，视觉规范与 campus-portal/components.js 保持一致。 */

const BACKEND_LABELS = {
	Running: '已连接',
	Stopped: '已断开',
	Starting: '连接中',
	Unavailable: '服务不可用',
	NeedsLogin: '需要登录',
	NeedsMachineAuth: '等待设备批准',
	NoState: '尚未就绪',
	InUseOtherUser: '其他用户正在使用'
};

// 安全写入纯文本，避免外部主机名、错误信息或登录地址被当作 HTML 解析。
function label(tag, text, cls) {
	const el = E(tag, cls ? { 'class': cls } : {});
	el.textContent = text == null ? '' : String(text);
	return el;
}

// 兼容数组或对象映射形式的列表返回值。
function array(v) {
	if (Array.isArray(v)) return v;
	if (!v || typeof v !== 'object') return [];
	return Object.keys(v).map(k => v[k]);
}

function bytes(value) {
	const size = Number(value);
	if (value == null || value === '' || !Number.isFinite(size) || size < 0)
		return '—';
	const units = [ 'B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB', 'EiB' ];
	const idx = Math.min(units.length - 1, Math.floor(Math.log2(Math.max(1, size)) / 10));
	return (size / Math.pow(1024, idx)).toFixed(idx ? 1 : 0) + ' ' + units[idx];
}

function addresses(peer) {
	return Array.isArray(peer && peer.ips) ? peer.ips.filter(Boolean) : [];
}

function hostname(peer) {
	return (peer && (peer.hostname || peer.dns_name)) || '—';
}

function stateText(s) {
	if (!s) return '读取中';
	if (!s.installed) return '未安装';
	if (!s.running) return '服务已停止';
	return BACKEND_LABELS[s.backend_state] || '等待连接';
}

function stateTone(s) {
	if (!s) return 'muted';
	if (!s.installed) return 'err';
	if (!s.running) return 'muted';
	if (s.backend_state === 'Running') return 'ok';
	if (s.backend_state === 'NeedsLogin' || s.backend_state === 'NeedsMachineAuth' || s.backend_state === 'Starting')
		return 'warn';
	return 'muted';
}

function campusStatus(s) {
	if (!s || !s.campus_pin_detected)
		return '未检测到校园网多拨放行规则';
	const port = s.campus_pin_port;
	if (!port)
		return '已检测到校园网分流，未指定入站端口';
	if (s.prefs && port !== s.prefs.port)
		return '多拨放行端口为 ' + port + '，与监听端口 ' + s.prefs.port + ' 不一致';
	return '校园网多拨已自动放行 Tailscale 出入站流量';
}

function connection(peer) {
	if (!peer.online) return '—';
	if (peer.direct || peer.cur_addr) return '直连';
	if (peer.relay) return 'DERP 中继 · ' + peer.relay;
	return peer.active ? '传输中' : '空闲';
}

function systemName(os) {
	switch (String(os || '').toLowerCase()) {
	case 'android': return '安卓';
	case 'darwin': case 'macos': return 'macOS';
	case 'ios': return 'iOS';
	case 'windows': return 'Windows';
	case 'linux': return 'Linux';
	default: return os || '—';
	}
}

// 两个时间戳都可能缺失或为 Go 零值，取最近一次有效记录。
function lastActive(peer) {
	let latest = 0;
	for (const value of [ peer.last_seen, peer.last_write ]) {
		const time = Date.parse(value);
		if (time > latest) latest = time;
	}
	return latest ? new Date(latest).toLocaleString('zh-CN', { hour12: false }) : '—';
}

// 严格校验控制面返回的登录地址，仅允许无凭据的 http(s) URL。
function safeUrl(raw) {
	if (typeof raw !== 'string' || !/^https?:\/\/[^\s\\\x00-\x1f\x7f]+$/i.test(raw))
		return '';
	try {
		const url = new URL(raw);
		if (!url.username && !url.password)
			return url.href;
	} catch (err) {
		return '';
	}
	return '';
}

// 路由器常通过 HTTP 管理，剪贴板 API 不可用时降级为选中输入框。
async function copyUrl(input, feedback) {
	try {
		await navigator.clipboard.writeText(input.value);
	} catch (err) {
		input.focus();
		input.select();
		try {
			if (!document.execCommand('copy'))
				throw new Error();
		} catch (failure) {
			feedback.textContent = '链接已选中，请手动复制。';
			return;
		}
	}
	feedback.textContent = '已复制登录链接。';
}

// ---------- 通用 UI 构造器 ----------

function pill(text, tone) {
	return label('span', text, 'ts-pill is-' + (tone || 'muted'));
}

function setPill(el, text, tone) {
	const cls = 'ts-pill is-' + (tone || 'muted');
	if (el.textContent !== text) el.textContent = text;
	if (el.className !== cls) el.className = cls;
}

function tag(text, tone) {
	return label('span', text, 'ts-tag' + (tone ? ' is-' + tone : ''));
}

function setTag(el, text, tone) {
	const cls = 'ts-tag' + (tone ? ' is-' + tone : '');
	if (el.textContent !== text) el.textContent = text;
	if (el.className !== cls) el.className = cls;
}

function btn(text, onClick, variant, attrs) {
	const cls = 'ts-btn' + (variant ? ' ' + variant : '');
	const a = Object.assign({ type: 'button', 'class': cls }, attrs || {});
	if (typeof onClick === 'function')
		a.click = ui.createHandlerFn(null, onClick);
	return E('button', a, text);
}

// 胶囊滑动开关，提供 _setChecked / _setDisabled 便于表单重置与只读联动。
function toggle(checked, onChange, labelText, disabled) {
	const input = E('input', { type: 'checkbox', disabled: disabled ? '' : null });
	input.checked = !!checked;
	if (typeof onChange === 'function') {
		input.addEventListener('change', () => onChange(input.checked));
	}
	const nodes = [ input, E('span', { 'class': 'ts-switch-track' }) ];
	if (labelText) nodes.push(label('span', labelText));
	const el = E('label', { 'class': 'ts-switch' + (disabled ? ' is-disabled' : '') }, nodes);
	el._input = input;
	el._setChecked = v => { input.checked = !!v; };
	el._setDisabled = off => {
		input.disabled = !!off;
		el.classList.toggle('is-disabled', !!off);
	};
	return el;
}

function textInput(value, attrs) {
	return E('input', Object.assign({
		type: 'text',
		value: value == null ? '' : String(value)
	}, attrs || {}));
}

function select(value, choices, attrs) {
	return E('select', attrs || {}, choices.map(c => E('option', {
		value: c[0],
		selected: String(c[0]) === String(value) ? '' : null
	}, c[1])));
}

// 表单行：左侧标签、右侧控件 + 可选校验错误行 + 可选说明文案。
function field(labelText, control, note) {
	const children = Array.isArray(control) ? control.slice() : [ control ];
	const errNode = E('div', { 'class': 'ts-field-error', role: 'alert' });
	children.push(errNode);
	if (note) children.push(label('div', note, 'ts-muted'));
	const el = E('div', { 'class': 'ts-field' }, [
		label('div', labelText, 'ts-field-label'),
		E('div', { 'class': 'ts-field-ctrl' }, children)
	]);
	el._error = errNode;
	return el;
}

function fold(title, bodyNodes, open) {
	const attrs = { 'class': 'ts-fold' };
	if (open) attrs.open = '';
	return E('details', attrs, [
		label('summary', title),
		E('div', { 'class': 'ts-fold-body' }, bodyNodes)
	]);
}

function card(title, bodyNodes, headRight, flush) {
	const headChildren = [ label('h3', title, 'ts-card-title') ];
	if (headRight) {
		headChildren.push(E('div', { 'class': 'ts-row-actions' }, Array.isArray(headRight) ? headRight : [ headRight ]));
	}
	return E('section', { 'class': 'ts-card' }, [
		E('div', { 'class': 'ts-card-head' }, headChildren),
		E('div', { 'class': 'ts-card-body' + (flush ? ' is-flush' : '') }, bodyNodes)
	]);
}

function kpi(labelText, valueText, subText) {
	const valNode = label('div', valueText || '—', 'ts-kpi-value ts-num');
	const subNode = label('div', subText || '', 'ts-kpi-sub');
	const el = E('div', { 'class': 'ts-kpi' }, [
		label('div', labelText, 'ts-kpi-label'),
		valNode,
		subNode
	]);
	return { el, value: valNode, sub: subNode };
}

function confirmModal(title, message, onConfirm) {
	ui.showModal(title, [
		label('p', message),
		E('div', { 'class': 'right', style: 'margin-top:16px;display:flex;justify-content:flex-end;gap:8px' }, [
			btn('取消', () => ui.hideModal()),
			btn('确认' + title, () => {
				ui.hideModal();
				onConfirm();
			}, 'is-danger')
		])
	]);
}

return baseclass.extend({
	label,
	array,
	bytes,
	addresses,
	hostname,
	stateText,
	stateTone,
	campusStatus,
	connection,
	systemName,
	lastActive,
	safeUrl,
	copyUrl,
	pill,
	setPill,
	tag,
	setTag,
	btn,
	toggle,
	textInput,
	select,
	field,
	fold,
	card,
	kpi,
	confirmModal
});
