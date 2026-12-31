'use strict';
'require view';
'require ui';
'require poll';
'require tailscale.api as api';
'require tailscale.components as UI';
'require tailscale.settings as Settings';
'require tailscale.diagnostics as Diagnostics';

/* Tailscale 主视图：采用与校园网多拨一致的视觉体系，保留 LuCI 标准底部保存/应用/重置栏。 */

const STYLE_VERSION = '1.2.0-cp1';

function ensureStylesheet() {
	const href = L.resource('tailscale/style.css') + '?v=' + STYLE_VERSION;
	if (document.querySelector('link[data-ts-style="' + STYLE_VERSION + '"]'))
		return;
	document.head.appendChild(E('link', {
		rel: 'stylesheet',
		href: href,
		'data-ts-style': STYLE_VERSION
	}));
}

function notify(message, type) {
	ui.addNotification(null, E('p', {}, [ UI.label('span', message) ]), type || 'info');
}

function emptyStatus(errorMsg) {
	return {
		_load_error: errorMsg || '',
		installed: false,
		running: false,
		enabled: false,
		hnat_bypass: false,
		version: '',
		backend_state: 'Unavailable',
		auth_url: '',
		self: {},
		peers: [],
		prefs: {},
		access_control: {},
		wan_zones: [],
		allowed_wan_zones: [],
		firewall_conflict: false,
		local_subnets: [],
		iface: {},
		campus_pin_detected: false,
		campus_pin_port: null
	};
}

return view.extend({
	load: function() {
		ensureStylesheet();
		return api.status().catch(err => emptyStatus(err && err.message ? err.message : '无法读取服务状态'));
	},

	render: function(initialStatus) {
		ensureStylesheet();
		const self = this;

		this._readonly = (typeof L.hasViewPermission === 'function') ? !L.hasViewPermission() : false;
		this._state = initialStatus;
		this._initialSynced = !initialStatus._load_error;
		this._busy = false;
		this._generation = 0;
		this._pendingUrl = '';
		this._lastLoginUrl = null;
		this._lastPeersSnapshot = '';
		this._activeTab = 'overview';

		// ==================== 顶栏（与校园网多拨保持一致） ====================
		this._headerPill = UI.pill('加载中', 'muted');
		this._dirtyBadge = E('span', { 'class': 'ts-dirty-dot', hidden: '' }, '● 有未保存修改');

		this._btnStart = UI.btn('启动', () => self._runService('start', '启动'), 'is-primary');
		this._btnStop = UI.btn('停止', () => self._runService('stop', '停止'));
		this._btnRestart = UI.btn('重启', () => self._runService('restart', '重启'));
		this._btnUp = UI.btn('连接', () => self._reconnect(), 'is-primary', { title: '使用已保存的组网偏好重连' });
		this._btnDown = UI.btn('断开', () => self._confirmAndRun(
			'断开',
			'断开后将暂停 Tailscale 组网连接，可能中断通过组网建立的管理会话，确定继续吗？',
			() => api.down()
		));
		this._btnLogout = UI.btn('注销', () => self._confirmAndRun(
			'注销',
			'注销会移除本机登录凭据，之后需要重新授权，且可能中断组网连接，确定继续吗？',
			() => api.logout()
		), 'is-danger');

		const header = E('div', { 'class': 'ts-header' }, [
			E('div', { 'class': 'ts-header-left' }, [
				E('h2', { 'class': 'ts-title' }, 'Tailscale'),
				this._headerPill,
				this._dirtyBadge
			]),
			E('div', { 'class': 'ts-header-actions' }, [
				this._btnStart,
				this._btnUp,
				this._btnDown,
				this._btnRestart,
				this._btnStop,
				this._btnLogout
			])
		]);

		// ==================== 下划线标签栏（极简 3 标签） ====================
		const tabDefs = [
			[ 'overview', '总览与节点' ],
			[ 'settings', '子网与组网设置' ],
			[ 'diagnostics', '接口与日志' ]
		];
		this._tabButtons = {};
		this._tabPanes = {};

		const tabBar = E('div', { 'class': 'ts-tabs', role: 'tablist' }, tabDefs.map(t => {
			const b = E('button', {
				type: 'button',
				'class': 'ts-tab' + (t[0] === self._activeTab ? ' is-active' : ''),
				role: 'tab',
				'aria-selected': t[0] === self._activeTab ? 'true' : 'false',
				click: () => self.switchTab(t[0])
			}, t[1]);
			self._tabButtons[t[0]] = b;
			return b;
		}));

		// ==================== 标签页 1：总览与节点 ====================
		this._warningBanner = E('div', { 'class': 'ts-banner is-warn ts-hidden', role: 'alert' });
		this._loginHost = E('div');
		this._banners = E('div', { 'class': 'ts-banners', 'aria-live': 'polite' }, [
			this._warningBanner,
			this._loginHost
		]);

		this._kpiState = UI.kpi('服务与连接状态', '—', '—');
		this._kpiAddress = UI.kpi('Tailscale 虚拟地址', '—', '—');
		this._kpiPeers = UI.kpi('在线节点', '—', '—');
		this._kpiAccel = UI.kpi('硬件加速与多拨', '—', '—');

		this._peersHost = E('div', { 'class': 'ts-table-wrap' });
		this._peersCountTag = UI.tag('0 节点');
		const peersCard = UI.card('节点列表', [ this._peersHost ], this._peersCountTag, true);

		this._tabPanes.overview = E('div', { 'class': 'ts-pane' }, [
			this._banners,
			E('div', { 'class': 'ts-kpi-grid' }, [
				this._kpiState.el,
				this._kpiAddress.el,
				this._kpiPeers.el,
				this._kpiAccel.el
			]),
			peersCard
		]);

		// ==================== 标签页 2：子网与组网设置 ====================
		this._settingsView = Settings.create(initialStatus, {
			readonly: this._readonly || !initialStatus.installed,
			onDirtyChange: dirty => self._updateDirtyBadge(dirty)
		});
		this._tabPanes.settings = this._settingsView.element;

		// ==================== 标签页 3：接口与日志 ====================
		this._diagView = Diagnostics.create();
		this._tabPanes.diagnostics = this._diagView.element;

		Object.keys(this._tabPanes).forEach(k => {
			if (k !== self._activeTab)
				self._tabPanes[k].setAttribute('hidden', '');
		});

		this._root = E('div', { 'class': 'ts-app' }, [
			header,
			tabBar,
			this._tabPanes.overview,
			this._tabPanes.settings,
			this._tabPanes.diagnostics
		]);

		this._paintStatus(initialStatus);
		if (initialStatus._load_error)
			this._setWarning('初次读取状态失败，稍后自动重试：' + initialStatus._load_error);

		// 5 秒静默轮询：仅刷新状态、节点表、诊断与日志，绝不覆写用户正在编辑的表单。
		let mounted = false, polling = false, lastPoll = 0;
		const tick = () => {
			if (self._root.isConnected) mounted = true;
			else if (mounted) return poll.remove(tick);
			if (document.hidden || self._busy || polling || Date.now() - lastPoll < 4000) return;
			lastPoll = Date.now();
			if (self._activeTab === 'diagnostics')
				self._diagView.refreshLogs();
			polling = true;
			return self._refreshStatus(true).finally(() => { polling = false; });
		};
		poll.add(tick, 5);

		return this._root;
	},

	switchTab: function(id) {
		const self = this;
		this._activeTab = id;
		Object.keys(this._tabButtons).forEach(k => {
			const on = k === id;
			self._tabButtons[k].classList.toggle('is-active', on);
			self._tabButtons[k].setAttribute('aria-selected', on ? 'true' : 'false');
			if (on) self._tabPanes[k].removeAttribute('hidden');
			else self._tabPanes[k].setAttribute('hidden', '');
		});
		if (id === 'diagnostics')
			this._diagView.refreshLogs();
	},

	_updateDirtyBadge: function(dirty) {
		if (dirty) this._dirtyBadge.removeAttribute('hidden');
		else this._dirtyBadge.setAttribute('hidden', '');
	},

	_setWarning: function(message) {
		if (!message) {
			this._warningBanner.textContent = '';
			this._warningBanner.classList.add('ts-hidden');
		} else {
			this._warningBanner.textContent = message;
			this._warningBanner.classList.remove('ts-hidden');
		}
	},

	// 保持同一登录链接对应的输入框实例不被轮询重建，避免打断用户选中复制。
	_showLoginUrl: function(rawUrl) {
		if (rawUrl === this._lastLoginUrl)
			return;
		this._lastLoginUrl = rawUrl;
		if (rawUrl === null) {
			this._loginHost.replaceChildren();
			return;
		}
		const url = UI.safeUrl(rawUrl);
		const banner = E('div', { 'class': 'ts-banner is-info ts-banner-stack' }, [
			UI.label('strong', '需要登录 Tailscale 以完成设备授权')
		]);
		if (!url) {
			banner.appendChild(UI.label('div', rawUrl
				? '登录地址无效，请检查控制服务器设置。'
				: '请点击「连接并获取登录链接」，然后在浏览器中完成设备授权。'));
			const getBtn = UI.btn('连接并获取登录链接', () => this._reconnect(), 'is-primary is-sm', {
				disabled: (this._readonly || this._busy || !this._state || !this._state.installed) ? '' : null
			});
			getBtn.classList.add('ts-login-action');
			banner.appendChild(E('div', { 'class': 'ts-login-row' }, [ getBtn ]));
		} else {
			if (url.startsWith('http://')) {
				banner.appendChild(UI.label('div', '注意：此登录地址使用明文 HTTP，请先确认控制服务器与网络环境可信。', 'ts-field-error'));
			}
			const input = E('input', {
				type: 'text',
				readonly: 'readonly',
				'class': 'ts-mono',
				'aria-label': '登录链接'
			});
			input.value = url;

			const openLink = UI.label('a', '打开登录链接 ↗', 'ts-btn is-primary is-sm');
			openLink.href = url;
			openLink.target = '_blank';
			openLink.rel = 'noopener noreferrer';
			openLink.referrerPolicy = 'no-referrer';

			const feedback = UI.label('div', '授权完成后页面将自动刷新。请勿向他人分享此链接。', 'ts-muted');
			feedback.setAttribute('role', 'status');

			banner.appendChild(E('div', { 'class': 'ts-login-row' }, [
				input,
				openLink,
				UI.btn('复制链接', () => UI.copyUrl(input, feedback), 'is-sm')
			]));
			banner.appendChild(feedback);
		}
		this._loginHost.replaceChildren(banner);
	},

	_syncHeaderButtons: function() {
		const s = this._state;
		const locked = this._readonly || this._busy || !s || !s.installed;
		const running = !!(s && s.running);
		const connected = running && s.backend_state === 'Running';
		const stopped = !running || s.backend_state === 'Stopped';

		// 按运行状态展示与禁用快捷操作按钮，保持顶栏简洁有序。
		this._btnStart.hidden = running;
		this._btnStart.disabled = locked || running;

		this._btnUp.hidden = !running || connected;
		this._btnUp.disabled = locked;

		this._btnDown.hidden = !running || stopped;
		this._btnDown.disabled = locked || stopped;

		this._btnRestart.hidden = !running;
		this._btnRestart.disabled = locked || !running;

		this._btnStop.hidden = !running;
		this._btnStop.disabled = locked || !running;

		this._btnLogout.hidden = !running;
		this._btnLogout.disabled = locked || !running;

		this._loginHost.querySelectorAll('.ts-login-action').forEach(b => { b.disabled = locked; });
		this._root.setAttribute('aria-busy', String(this._busy));
	},

	_renderPeersTable: function(s) {
		const peers = UI.array(s && s.peers);
		const local = s && s.self && (s.self.hostname || s.self.dns_name || UI.addresses(s.self).length || s.self.online)
			? s.self : null;
		const total = peers.length + (local ? 1 : 0);
		UI.setTag(this._peersCountTag, total + ' 个节点');

		const snapshot = JSON.stringify([ local, peers ]);
		if (snapshot === this._lastPeersSnapshot)
			return;
		this._lastPeersSnapshot = snapshot;

		if (!total) {
			this._peersHost.replaceChildren(E('div', { 'class': 'ts-empty' }, '暂无节点，连接 Tailscale 网络后将在此显示本机与全部对等节点。'));
			return;
		}

		const titles = [ '主机名', '组网地址', '操作系统', '连接方式', '接收 / 发送', '最后活跃时间', '状态' ];
		const tbody = E('tbody');

		function addRow(peer, isLocal) {
			const nameChildren = [ UI.label('bdi', UI.hostname(peer)) ];
			const tags = [];
			if (isLocal) tags.push(UI.tag('本机', 'accent'));
			if (peer.exit_node) tags.push(UI.tag('当前出口', 'ok'));
			else if (peer.exit_node_option) tags.push(UI.tag('可作出口', 'warn'));
			if (tags.length) nameChildren.push(E('span', { 'class': 'ts-tag-group' }, tags));

			const ips = UI.addresses(peer);
			tbody.appendChild(E('tr', {}, [
				E('td', {}, nameChildren),
				E('td', { 'class': 'ts-mono' }, (ips.length ? ips : [ '—' ]).map(ip => UI.label('div', ip))),
				UI.label('td', UI.systemName(peer.os)),
				UI.label('td', isLocal ? '本机' : UI.connection(peer)),
				UI.label('td', UI.bytes(peer.rx_bytes) + ' / ' + UI.bytes(peer.tx_bytes), 'ts-mono'),
				UI.label('td', UI.lastActive(peer), 'ts-muted'),
				E('td', {}, [ UI.pill(peer.online ? '在线' : '离线', peer.online ? 'ok' : 'muted') ])
			]));
		}

		if (local) addRow(local, true);
		peers.forEach(p => addRow(p, false));

		this._peersHost.replaceChildren(E('table', { 'class': 'ts-table', 'aria-label': 'Tailscale 节点列表' }, [
			E('thead', {}, [ E('tr', {}, titles.map(t => UI.label('th', t))) ]),
			tbody
		]));
	},

	_paintStatus: function(s) {
		this._state = s;
		if (s.running && s.backend_state === 'NeedsLogin') {
			if (s.auth_url) this._pendingUrl = '';
		} else if (!s.running || ![ 'Starting', 'Unavailable' ].includes(s.backend_state)) {
			this._pendingUrl = '';
		}

		// 顶部状态胶囊
		UI.setPill(this._headerPill, UI.stateText(s), UI.stateTone(s));

		// KPI 卡片
		const local = s.self || {};
		const hasSelf = !!(local.hostname || local.dns_name || UI.addresses(local).length || local.online);
		const ips = UI.addresses(local);
		const peers = UI.array(s.peers);
		const online = peers.filter(p => p.online).length + (local.online ? 1 : 0);
		const total = peers.length + (hasSelf ? 1 : 0);

		this._kpiState.value.textContent = UI.stateText(s);
		this._kpiState.sub.textContent = (s.enabled ? '开机自启' : '手动启动') + (s.version ? (' · v' + s.version) : '');

		this._kpiAddress.value.textContent = ips[0] || '—';
		this._kpiAddress.sub.textContent = hasSelf
			? (UI.hostname(local) + (ips.length > 1 ? (' · +' + (ips.length - 1) + ' IP') : ''))
			: '尚未分配组网地址';

		this._kpiPeers.value.textContent = online + ' / ' + total;
		this._kpiPeers.sub.textContent = hasSelf ? '在线 / 总节点（含本机）' : '在线 / 远端节点';

		this._kpiAccel.value.textContent = s.hnat_bypass ? 'HNAT 旁路就绪' : '未检测到旁路';
		this._kpiAccel.sub.textContent = UI.campusStatus(s);

		// 异常提醒与登录横幅
		if (!s.installed && !s._load_error) {
			this._setWarning('未检测到 Tailscale 二进制文件（/usr/sbin/tailscale 或 /usr/sbin/tailscaled）。');
		} else if (s.firewall_conflict) {
			this._setWarning('防火墙冲突：tailscale_ui 或 tailscale0 已被其他配置占用，请前往「子网与组网设置」检查。');
		} else if (s.campus_pin_detected && s.campus_pin_port && s.prefs && s.campus_pin_port !== s.prefs.port) {
			this._setWarning('端口不一致：校园网多拨放行端口为 ' + s.campus_pin_port + '，当前守护进程监听端口为 ' + s.prefs.port + '。');
		} else if (!s._load_error) {
			this._setWarning('');
		}

		if (s.running && s.backend_state === 'NeedsLogin')
			this._showLoginUrl(s.auth_url || this._pendingUrl || '');
		else if (!s.running || ![ 'Starting', 'Unavailable' ].includes(s.backend_state) || !this._pendingUrl)
			this._showLoginUrl(null);

		this._renderPeersTable(s);
		this._diagView.update(s);
		this._settingsView.setReadonly(this._readonly || !s.installed);
		this._settingsView.updateLiveInfo(s);
		this._syncHeaderButtons();
	},

	_refreshStatus: async function(fromPoll) {
		const gen = ++this._generation;
		try {
			const s = await api.status();
			if (gen !== this._generation) return s;
			this._paintStatus(s);
			// 若首次加载失败导致空表单，首次轮询恢复时自动回填真实配置。
			if (fromPoll && !this._initialSynced) {
				this._initialSynced = true;
				this._settingsView.reset(s);
			}
			return s;
		} catch (err) {
			if (gen !== this._generation) return null;
			this._setWarning('状态更新失败，稍后自动重试：' + (err && err.message ? err.message : '无法连接路由器'));
			return null;
		}
	},

	_executeRuntimeAction: async function(title, action) {
		if (this._busy) return;
		this._busy = true;
		this._generation++;
		this._syncHeaderButtons();
		try {
			const res = await action();
			if (res && res.backend_state) {
				this._pendingUrl = res.auth_url || '';
				if (res.backend_state === 'NeedsLogin' || this._pendingUrl) {
					this._showLoginUrl(this._pendingUrl);
					this.switchTab('overview');
					notify('请通过顶部登录链接完成 Tailscale 授权。', 'info');
				} else {
					notify(title + '成功。', 'info');
				}
			} else {
				notify(title + '成功。', 'info');
			}
		} catch (err) {
			notify(title + '失败：' + (err && err.message ? err.message : '请稍后重试。'), 'danger');
		} finally {
			await this._refreshStatus(false);
			this._busy = false;
			this._syncHeaderButtons();
		}
	},

	_confirmAndRun: function(title, message, action) {
		UI.confirmModal(title, message, () => this._executeRuntimeAction(title, action));
	},

	_runService: function(action, title) {
		const call = () => api.service(action);
		if (action === 'start')
			this._executeRuntimeAction(title, call);
		else
			this._confirmAndRun(title, '此操作可能中断通过 Tailscale 建立的管理连接，确定继续吗？', call);
	},

	// 顶栏「连接」仅按已保存偏好重连，不读取表单未提交的草稿或密钥。
	_reconnect: function() {
		this._executeRuntimeAction('连接', () => api.up());
	},

	// ==================== LuCI 标准底部操作栏 ====================

	handleSaveApply: async function(ev, mode) {
		if (this._busy) return;
		if (!this._state || !this._state.installed) {
			notify('Tailscale 未安装或服务状态未就绪，无法保存并应用。', 'danger');
			return;
		}
		if (this._readonly) {
			notify('当前账号没有修改配置的权限。', 'danger');
			return;
		}

		const check = this._settingsView.validate();
		if (!check.ok) {
			this.switchTab('settings');
			notify('请先修正表单中标红的无效配置项后再提交。', 'warning');
			return;
		}

		const payload = this._settingsView.getPayload();
		// 提交前立刻清空一次性预认证密钥与重置开关，绝不落盘。
		this._settingsView.clearEphemeral();

		this._busy = true;
		this._generation++;
		this._syncHeaderButtons();
		const steps = [];

		try {
			if (payload.daemonChanged) {
				await api.saveDaemon(payload.daemon);
				steps.push('守护进程');
			}
			if (payload.accessChanged) {
				await api.saveAccess(payload.access);
				steps.push('访问控制');
			}

			const upRes = await api.up({
				...payload.network,
				auth_key: payload.ephemeral.auth_key,
				reset: payload.ephemeral.reset
			});
			steps.push('组网连接');

			const fresh = await this._refreshStatus(false);
			if (fresh)
				this._settingsView.reset(fresh);

			if (upRes && (upRes.backend_state === 'NeedsLogin' || upRes.auth_url)) {
				this._pendingUrl = upRes.auth_url || (fresh && fresh.auth_url) || '';
				this._showLoginUrl(this._pendingUrl);
				this.switchTab('overview');
				notify('已应用' + steps.join('、') + '，请通过顶部登录链接完成设备授权。', 'info');
			} else {
				notify('已保存并应用（' + steps.join('、') + '）。', 'info');
			}
		} catch (err) {
			const fresh = await this._refreshStatus(false);
			if (fresh)
				this._settingsView.syncBaseline(fresh);
			notify('保存并应用失败：' + (err && err.message ? err.message : '请检查配置与日志。'), 'danger');
		} finally {
			this._busy = false;
			this._syncHeaderButtons();
		}
	},

	handleSave: async function(ev) {
		if (this._busy) return;
		if (!this._state || !this._state.installed) {
			notify('Tailscale 未安装或服务状态未就绪，无法保存配置。', 'danger');
			return;
		}
		if (this._readonly) {
			notify('当前账号没有修改配置的权限。', 'danger');
			return;
		}

		const check = this._settingsView.validate();
		if (!check.ok) {
			this.switchTab('settings');
			notify('请先修正表单中标红的无效配置项后再保存。', 'warning');
			return;
		}

		const payload = this._settingsView.getPayload();
		// 「保存」绝不发送 auth_key、绝不触发 tailscale up。
		this._settingsView.clearEphemeral();

		this._busy = true;
		this._generation++;
		this._syncHeaderButtons();
		const steps = [];

		try {
			if (payload.daemonChanged) {
				await api.saveDaemon(payload.daemon);
				steps.push('守护进程');
			}
			if (payload.accessChanged) {
				await api.saveAccess(payload.access);
				steps.push('访问控制');
			}

			await api.savePrefs(payload.network);
			steps.push('组网偏好');

			const fresh = await this._refreshStatus(false);
			if (fresh)
				this._settingsView.reset(fresh);

			let msg = '配置已保存（' + steps.join('、') + '），未重新触发组网连接。';
			if (payload.ephemeral.auth_key)
				msg += '一次性预认证密钥不会写入配置，如需使用请点击「保存并应用」。';
			notify(msg, 'info');
		} catch (err) {
			const fresh = await this._refreshStatus(false);
			if (fresh)
				this._settingsView.syncBaseline(fresh);
			notify('保存配置失败：' + (err && err.message ? err.message : '请检查配置与日志。'), 'danger');
		} finally {
			this._busy = false;
			this._syncHeaderButtons();
		}
	},

	handleReset: async function(ev) {
		if (this._busy) return;
		this._busy = true;
		this._generation++;
		this._syncHeaderButtons();
		try {
			const fresh = await api.status();
			this._paintStatus(fresh);
			this._settingsView.reset(fresh);
			notify('已重置为当前已保存的配置。', 'info');
		} catch (err) {
			notify('重置失败：' + (err && err.message ? err.message : '无法读取当前配置。'), 'danger');
		} finally {
			this._busy = false;
			this._syncHeaderButtons();
		}
	}
});
