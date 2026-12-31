'use strict';
'require form';
'require view';
'require ui';
'require poll';
'require tailscale.api as api';
'require tailscale.status as S';
'require tailscale.diagnostics as diagnostics';
'require tailscale.form as tsForm';

function notify(message, type) {
	ui.addNotification(null, E('p', {}, [ S.label('span', message) ]), type || 'info');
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
		return api.status().catch(err => emptyStatus(err && err.message ? err.message : '无法读取服务状态'));
	},

	render: function(initialStatus) {
		if (!document.getElementById('ts-stylesheet')) {
			document.head.appendChild(E('link', {
				id: 'ts-stylesheet',
				rel: 'stylesheet',
				href: L.resource('tailscale/style.css')
			}));
		}

		const readonly = !L.hasViewPermission();
		const self = this;

		this._readonly = readonly;
		this._state = initialStatus;
		this._initialSynced = !initialStatus._load_error;
		this._busy = false;
		this._generation = 0;
		this._pendingUrl = '';
		this._activeTab = 'subnet';
		this._baseline = tsForm.buildBaseline(initialStatus);

		this._peersView = S.createPeersView();
		this._diagView = diagnostics.create();
		this._statusView = S.createStatusSection({
			service: (action, title) => self._runService(action, title),
			reconnect: () => self._reconnect(),
			down: () => self._confirmAndRun('断开', '断开后将暂停 Tailscale 组网连接，可能中断通过组网建立的管理会话，确定继续吗？', () => api.down()),
			logout: () => self._confirmAndRun('注销', '注销会移除本机登录凭据，之后需要重新授权，且可能中断组网连接，确定继续吗？', () => api.logout())
		}, readonly);

		this._formHost = E('div', { 'class': 'ts-form-host' });
		this._root = E('div', { 'class': 'ts-view' }, [ this._formHost ]);

		// 监听原生 LuCI 标签页切换，记录当前页并在切入「接口与日志」时立即刷新日志。
		const onTabChange = tab => {
			if (!tab) return;
			self._activeTab = tab;
			if (tab === 'diagnostics')
				self._diagView.refreshLogs();
		};
		this._root.addEventListener('cbi-tab-active', ev => {
			onTabChange(ev && ev.detail && ev.detail.tab);
		}, true);
		this._root.addEventListener('click', ev => {
			const li = ev.target && ev.target.closest ? ev.target.closest('.cbi-tabmenu li[data-tab]') : null;
			if (li) onTabChange(li.getAttribute('data-tab'));
		});

		this._paintStatus(initialStatus);
		if (initialStatus._load_error)
			this._statusView.setWarning('初次读取状态失败，稍后自动重试：' + initialStatus._load_error);

		// 5 秒静默轮询：仅更新顶部运行状态、节点表、接口流量与只读提示，绝不覆写表单输入。
		let mounted = false, polling = false, lastPoll = 0;
		const tick = () => {
			if (self._root.isConnected) mounted = true;
			else if (mounted) return poll.remove(tick);
			if (self._busy || polling || Date.now() - lastPoll < 4000) return;
			lastPoll = Date.now();
			if (self._diagView.element.offsetParent !== null)
				self._diagView.refreshLogs();
			polling = true;
			return self._refreshStatus(true).finally(() => { polling = false; });
		};

		return this._mountForm(initialStatus).then(() => {
			poll.add(tick, 5);
			return this._root;
		});
	},

	_mountForm: function(statusObj, targetTab) {
		const readonly = this._readonly || !statusObj.installed;
		this._formBundle = tsForm.create(statusObj, this._peersView, this._diagView, readonly);
		this._baseline = tsForm.buildBaseline(statusObj);

		return this._formBundle.map.render().then(mapEl => {
			// 将顶部运行状态区插在 cbi-map 标题描述之后、标签页配置段之前，呈现原生 LuCI 视觉层次。
			const firstSection = mapEl.querySelector('.cbi-section');
			if (firstSection)
				mapEl.insertBefore(this._statusView.element, firstSection);
			else
				mapEl.appendChild(this._statusView.element);

			this._formHost.replaceChildren(mapEl);
			this._formBundle.updateLiveInfo(statusObj);

			if (targetTab && targetTab !== 'subnet') {
				const tabLink = mapEl.querySelector('.cbi-tabmenu li[data-tab="' + targetTab + '"] a');
				if (tabLink) tabLink.click();
			}
			return mapEl;
		});
	},

	_paintStatus: function(s) {
		this._state = s;
		if (s.running && s.backend_state === 'NeedsLogin') {
			if (s.auth_url)
				this._pendingUrl = '';
		} else if (!s.running || ![ 'Starting', 'Unavailable' ].includes(s.backend_state)) {
			this._pendingUrl = '';
		}

		this._statusView.update(s, this._pendingUrl);
		this._peersView.update(s);
		this._diagView.update(s);
		if (this._formBundle)
			this._formBundle.updateLiveInfo(s);
	},

	_refreshStatus: async function(fromPoll) {
		const gen = ++this._generation;
		try {
			const s = await api.status();
			if (gen !== this._generation) return s;
			this._paintStatus(s);
			this._statusView.setWarning(s.installed ? '' : '未检测到 Tailscale 二进制文件（/usr/sbin/tailscale 或 /usr/sbin/tailscaled）。');
			// 若首次加载失败导致空表单，待首次轮询成功时自动回填真实配置。
			if (fromPoll && !this._initialSynced) {
				this._initialSynced = true;
				await this._mountForm(s, this._activeTab);
			}
			return s;
		} catch (err) {
			if (gen !== this._generation) return null;
			this._statusView.setWarning('状态更新失败，稍后自动重试。' + (err && err.message ? err.message : ''));
			return null;
		}
	},

	_executeRuntimeAction: async function(title, action) {
		if (this._busy) return;
		this._busy = true;
		this._generation++;
		this._statusView.setBusy(true);
		try {
			const res = await action();
			if (res && res.backend_state) {
				this._pendingUrl = res.auth_url || '';
				if (res.backend_state === 'NeedsLogin' || this._pendingUrl) {
					this._statusView.showLoginUrl(this._pendingUrl);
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
			this._statusView.setBusy(false);
		}
	},

	_confirmAndRun: function(title, message, action) {
		S.confirmAction(title, message, () => this._executeRuntimeAction(title, action));
	},

	_runService: function(action, title) {
		const call = () => api.service(action);
		if (action === 'start')
			this._executeRuntimeAction(title, call);
		else
			this._confirmAndRun(title, '此操作可能中断通过 Tailscale 建立的管理连接，确定继续吗？', call);
	},

	// 顶部快捷「连接」仅按已保存偏好重连，不读取表单未提交的草稿或密钥。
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

		// 使用 checkDepends() + parse() 校验并写回内存，避免 map.save() 清空 DOM 导致状态栏在提交或失败时消失。
		try {
			this._formBundle.map.checkDepends();
			await this._formBundle.map.parse();
		} catch (err) {
			notify('请先修正表单中标红的无效配置项后再提交。', 'warning');
			return;
		}

		const settings = this._formBundle.data.settings;
		const daemon = tsForm.extractDaemon(settings);
		const access = tsForm.extractAccess(settings);
		const network = tsForm.extractNetwork(settings);
		const ephemeral = tsForm.extractEphemeral(settings);

		// 立即清空一次性密钥与重置选项，避免落盘或残留。
		this._formBundle.clearEphemeral();

		const daemonChanged = !tsForm.shallowEqual(daemon, this._baseline.daemon);
		const accessChanged = !tsForm.shallowEqual(access, this._baseline.access) ||
			(this._baseline.accessPartial && access.ac_ts_to_wan);

		this._busy = true;
		this._generation++;
		this._statusView.setBusy(true);
		const steps = [];

		try {
			if (daemonChanged) {
				await api.saveDaemon(daemon);
				this._baseline.daemon = daemon;
				steps.push('守护进程');
			}
			if (accessChanged) {
				await api.saveAccess(access);
				this._baseline.access = access;
				this._baseline.accessPartial = false;
				steps.push('访问控制');
			}

			const upRes = await api.up({
				...network,
				auth_key: ephemeral.auth_key,
				reset: ephemeral.reset
			});
			this._baseline.network = network;
			steps.push('组网连接');

			const fresh = await this._refreshStatus(false);
			if (fresh)
				await this._mountForm(fresh, this._activeTab);

			if (upRes && (upRes.backend_state === 'NeedsLogin' || upRes.auth_url)) {
				this._pendingUrl = upRes.auth_url || '';
				this._statusView.showLoginUrl(this._pendingUrl);
				notify('已应用' + steps.join('、') + '，请通过顶部登录链接完成设备授权。', 'info');
			} else {
				notify('已保存并应用（' + steps.join('、') + '）。', 'info');
			}
		} catch (err) {
			const fresh = await this._refreshStatus(false);
			if (fresh)
				this._baseline = tsForm.buildBaseline(fresh);
			notify('保存并应用失败：' + (err && err.message ? err.message : '请检查配置与日志。'), 'danger');
		} finally {
			this._busy = false;
			this._statusView.setBusy(false);
		}
	},

	handleSave: async function(ev) {
		if (this._busy) return;
		if (!this._state || !this._state.installed) {
			notify('Tailscale 未安装或服务状态未就绪，无法保存配置。', 'danger');
			return;
		}

		try {
			this._formBundle.map.checkDepends();
			await this._formBundle.map.parse();
		} catch (err) {
			notify('请先修正表单中标红的无效配置项后再保存。', 'warning');
			return;
		}

		const settings = this._formBundle.data.settings;
		const daemon = tsForm.extractDaemon(settings);
		const access = tsForm.extractAccess(settings);
		const network = tsForm.extractNetwork(settings);
		const ephemeral = tsForm.extractEphemeral(settings);

		this._formBundle.clearEphemeral();

		const daemonChanged = !tsForm.shallowEqual(daemon, this._baseline.daemon);
		const accessChanged = !tsForm.shallowEqual(access, this._baseline.access) ||
			(this._baseline.accessPartial && access.ac_ts_to_wan);

		this._busy = true;
		this._generation++;
		this._statusView.setBusy(true);
		const steps = [];

		try {
			if (daemonChanged) {
				await api.saveDaemon(daemon);
				this._baseline.daemon = daemon;
				steps.push('守护进程');
			}
			if (accessChanged) {
				await api.saveAccess(access);
				this._baseline.access = access;
				this._baseline.accessPartial = false;
				steps.push('访问控制');
			}

			await api.savePrefs(network);
			this._baseline.network = network;
			steps.push('组网偏好');

			const fresh = await this._refreshStatus(false);
			if (fresh)
				await this._mountForm(fresh, this._activeTab);

			let msg = '配置已保存（' + steps.join('、') + '），未重新触发组网连接。';
			if (ephemeral.auth_key)
				msg += '一次性预认证密钥不会写入配置，如需使用请点击「保存并应用」。';
			notify(msg, 'info');
		} catch (err) {
			const fresh = await this._refreshStatus(false);
			if (fresh)
				this._baseline = tsForm.buildBaseline(fresh);
			notify('保存配置失败：' + (err && err.message ? err.message : '请检查配置与日志。'), 'danger');
		} finally {
			this._busy = false;
			this._statusView.setBusy(false);
		}
	},

	handleReset: async function(ev) {
		if (this._busy) return;
		this._busy = true;
		this._generation++;
		this._statusView.setBusy(true);
		try {
			const fresh = await api.status();
			this._paintStatus(fresh);
			await this._mountForm(fresh, this._activeTab);
			notify('已重置为当前已保存的配置。', 'info');
		} catch (err) {
			notify('重置失败：' + (err && err.message ? err.message : '无法读取当前配置。'), 'danger');
		} finally {
			this._busy = false;
			this._statusView.setBusy(false);
		}
	}
});
