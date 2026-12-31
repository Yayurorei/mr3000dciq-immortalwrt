'use strict';
'require view';
'require ui';
'require poll';
'require easytier.api as api';
'require easytier.components as UI';
'require easytier.settings as Settings';

/* EasyTier 25.12 LuCI 主视图：复用校园网多拨视觉体系 + 标准底部保存/重置操作栏。 */

var STYLE_VERSION = '1.2.0-cp1';
var ACCESS_KEYS = [ 'ac_et_to_lan', 'ac_lan_to_et', 'ac_et_to_wan', 'ac_masq' ];

function notify(message, type) {
	ui.addNotification(null, E('p', {}, [ UI.text(message) ]), type || 'info');
}

function isOn(v) {
	return v === '1' || v === 1 || v === true;
}

function ensureStylesheet() {
	var href = L.resource('easytier/style.css') + '?v=' + STYLE_VERSION;
	var existing = document.querySelector('link[data-et-style="' + STYLE_VERSION + '"]');
	if (existing) return;
	document.head.appendChild(E('link', {
		rel: 'stylesheet',
		href: href,
		'data-et-style': STYLE_VERSION
	}));
}

return view.extend({
	load: function() {
		ensureStylesheet();
		return api.status(true);
	},

	render: function(data) {
		var self = this;
		var readonly = (typeof L.hasViewPermission === 'function') ? !L.hasViewPermission() : false;

		this.readonly = readonly;
		this.dirty = false;
		this.busy = false;
		this.activeTab = 'overview';
		this.statusSeq = 0;
		this.logSeq = 0;
		this.logsActive = false;
		this.logFollow = true;
		this.trafficMeter = UI.createTrafficMeter();
		this.lastData = data || {};

		// ==================== 顶栏（与校园网多拨对齐） ====================
		this.headerPill = UI.pill('加载中', 'muted');
		this.dirtyBadge = E('span', { 'class': 'et-dirty-dot', hidden: '' }, [ UI.text('● 有未保存修改') ]);

		this.enableToggle = UI.toggle(isOn(data.config && data.config.enabled), function(val) {
			self.settings.setEnabled(val);
			self.markDirty();
		}, '启用服务', readonly);

		this.actionButtons = [
			{ cmd: 'start', label: '启动', variant: 'is-primary' },
			{ cmd: 'stop', label: '停止', variant: 'is-danger' },
			{ cmd: 'restart', label: '重启', variant: '' }
		].map(function(item) {
			return UI.btn(item.label, function() {
				return self.runServiceAction(item.cmd);
			}, item.variant, { disabled: readonly ? '' : null });
		});

		var header = E('div', { 'class': 'et-header' }, [
			E('div', { 'class': 'et-header-left' }, [
				E('h2', { 'class': 'et-title' }, [ UI.text('EasyTier') ]),
				this.headerPill,
				this.dirtyBadge
			]),
			E('div', { 'class': 'et-header-actions' }, [ this.enableToggle ].concat(
				readonly ? [ UI.tag('只读模式') ] : this.actionButtons
			))
		]);

		// ==================== 极简 3 标签下划线导航 ====================
		var tabDefs = [
			[ 'overview', '总览与节点' ],
			[ 'settings', '组网与代理设置' ],
			[ 'diagnostics', '接口与日志' ]
		];
		this.tabButtons = {};
		this.tabPanes = {};

		var tabBar = E('div', { 'class': 'et-tabs', role: 'tablist', 'aria-label': 'EasyTier 功能页签' }, tabDefs.map(function(t) {
			var btn = E('button', {
				type: 'button',
				'class': 'et-tab' + (t[0] === self.activeTab ? ' is-active' : ''),
				role: 'tab',
				'aria-selected': t[0] === self.activeTab ? 'true' : 'false',
				click: function() { self.switchTab(t[0]); }
			}, [ UI.text(t[1]) ]);
			self.tabButtons[t[0]] = btn;
			return btn;
		}));

		// 构建 3 个标签页面板
		this.tabPanes.overview = this.buildOverviewPane();
		this.settings = Settings.create(data, {
			readonly: readonly,
			onDirty: function() { self.markDirty(); }
		});
		this.tabPanes.settings = this.settings.el;
		this.tabPanes.diagnostics = this.buildDiagnosticsPane();

		Object.keys(this.tabPanes).forEach(function(k) {
			if (k !== self.activeTab) this.tabPanes[k].setAttribute('hidden', '');
		}, this);

		this.root = E('div', { 'class': 'et-app' }, [
			header,
			tabBar,
			this.tabPanes.overview,
			this.tabPanes.settings,
			this.tabPanes.diagnostics
		]);

		// 首次渲染实时数据（不覆写草稿）
		this.applyLiveData(data);

		// 每 5 秒刷新运行状态，仅总览页需要节点表和路由表。
		this.pollStatusFn = function() {
			if (!self.root || !self.root.isConnected) {
				poll.remove(self.pollStatusFn);
				self.setLogsActive(false);
				return Promise.resolve();
			}
			if (document.hidden || self.busy) return Promise.resolve();
			return self.refreshLive();
		};
		poll.add(this.pollStatusFn, 5);

		return this.root;
	},

	// ==================== 标签页 1：总览与节点 ====================
	buildOverviewPane: function() {
		this.bannersNode = E('div', { 'class': 'et-banners', 'aria-live': 'polite' });
		this.kpiService = UI.kpi('服务与接口', '—', '—');
		this.kpiIdentity = UI.kpi('虚拟 IP / 主机名', '—', '—');
		this.kpiPeers = UI.kpi('在线对等节点', '—', '—');
		this.kpiHnat = UI.kpi('HNAT 旁路与放行', '—', '—');

		this.freshnessNode = E('span', { 'class': 'et-muted' }, [ UI.text('正在读取状态…') ]);
		this.peersHost = E('div', {});
		this.routesHost = E('div', {});

		return E('div', { 'class': 'et-pane' }, [
			this.bannersNode,
			E('div', { 'class': 'et-kpi-grid' }, [
				this.kpiService.el,
				this.kpiIdentity.el,
				this.kpiPeers.el,
				this.kpiHnat.el
			]),
			UI.card('在线对等节点', [ this.peersHost ], this.freshnessNode, true),
			UI.card('虚拟路由与子网代理', [ this.routesHost ], null, true)
		]);
	},

	// ==================== 标签页 3：接口与日志 ====================
	buildDiagnosticsPane: function() {
		var self = this;
		this.ifaceHost = E('div', {});
		this.checksHost = E('div', {});
		this.logFeedback = E('span', { 'class': 'et-muted', role: 'status' }, [ UI.text('切换到此页签时自动读取日志') ]);
		this.logReloadBtn = UI.btn('刷新日志', function() { return self.refreshLogs(true); }, 'is-sm');
		this.logPre = E('pre', { 'class': 'et-pre', tabindex: '0', 'aria-label': 'EasyTier 运行日志' }, [ UI.text('暂无运行日志') ]);

		this.logPre.addEventListener('scroll', function() {
			self.logFollow = self.logPre.scrollHeight - self.logPre.scrollTop - self.logPre.clientHeight < 16;
		});

		return E('div', { 'class': 'et-pane' }, [
			UI.card('虚拟网卡实时状态', [ this.ifaceHost ], null, true),
			UI.card('HNAT 旁路与防火墙检查', [ this.checksHost ], null, true),
			UI.card('运行日志（已自动脱敏敏感凭据）', [ this.logPre ], [ this.logFeedback, this.logReloadBtn ])
		]);
	},

	switchTab: function(id) {
		var self = this;
		if (id === this.activeTab) return;
		this.activeTab = id;
		Object.keys(this.tabButtons).forEach(function(k) {
			var on = k === id;
			self.tabButtons[k].classList.toggle('is-active', on);
			self.tabButtons[k].setAttribute('aria-selected', on ? 'true' : 'false');
			if (on) self.tabPanes[k].removeAttribute('hidden');
			else self.tabPanes[k].setAttribute('hidden', '');
		});
		this.setLogsActive(id === 'diagnostics');
		if (id === 'overview' && !this.busy)
			this.refreshLive();
	},

	markDirty: function() {
		this.dirty = true;
		this.dirtyBadge.removeAttribute('hidden');
	},

	clearDirty: function() {
		this.dirty = false;
		this.dirtyBadge.setAttribute('hidden', '');
	},

	setBusy: function(busy) {
		this.busy = !!busy;
		this.enableToggle._setDisabled(this.readonly || this.busy);
		this.actionButtons.forEach(function(btn) {
			btn.disabled = this.readonly || this.busy;
		}, this);
		if (this.settings) this.settings.setDisabled(this.busy);
	},

	// 仅更新实时展示与辅助缓存，绝不覆写用户正在编辑的草稿表单。
	applyLiveData: function(data, detail) {
		var d = data || {};
		this.lastData = d;

		var cfg = d.config || {};
		var node = d.node || {};
		var iface = d.iface || {};
		var ac = d.access_control || {};
		var peerInfo = UI.splitPeers(d);
		var peers = peerInfo.remote;
		var local = peerInfo.local;
		var routes = Array.isArray(d.routes) ? d.routes.filter(Boolean) : [];

		var devName = iface.name || cfg.dev_name || 'easytier0';
		var bypassWarning = Settings.bypassWarning(d, devName);
		var linkText = !iface.present ? '未检测到接口' : iface.up ? '已连接' : '未启用';
		var linkTone = !iface.present ? 'muted' : iface.up ? 'ok' : 'warn';
		var address = iface.ipv4 || node.ipv4_addr || node.ipv4 || local.ipv4 || '—';
		var hostName = node.hostname || local.hostname || cfg.hostname || '—';
		var version = d.version || node.version || '未知版本';

		// 顶栏状态胶囊
		if (!d.installed) {
			this.headerPill.className = 'et-pill is-err';
			this.headerPill.textContent = '内核未安装';
		}
		else if (d.running) {
			this.headerPill.className = 'et-pill is-ok';
			this.headerPill.textContent = '运行中 · ' + UI.modeLabel(cfg.mode);
		}
		else {
			this.headerPill.className = 'et-pill is-muted';
			this.headerPill.textContent = '已停止 · ' + UI.modeLabel(cfg.mode);
		}

		// 条件提示横幅
		var banners = [];
		if (!d.installed) {
			banners.push(E('div', { 'class': 'et-banner is-err' }, [
				UI.text('未检测到 /usr/bin/easytier-core 或 easytier-cli，请确认固件已正确安装 EasyTier 核心组件。')
			]));
		}
		if (d.running && bypassWarning) {
			banners.push(E('div', { 'class': 'et-banner is-warn' }, [
				UI.text(bypassWarning)
			]));
		}
		this.bannersNode.replaceChildren.apply(this.bannersNode, banners);

		// 四格 KPI 卡片
		this.kpiService.value.textContent = !d.installed ? '未安装' : d.running ? '运行中' : '已停止';
		this.kpiService.sub.textContent = devName + '（' + linkText + '） · ' + version;

		this.kpiIdentity.value.textContent = address;
		this.kpiIdentity.sub.textContent = '主机名：' + hostName;

		this.kpiHnat.value.textContent = d.hnat_bypass ? '已旁路' : d.hnat_bypass_table ? '网卡未覆盖' : '旁路表未启用';
		this.kpiHnat.sub.textContent = (ac.zone_active && ac.et_to_lan) ? '局域网子网已放行' : '局域网子网未放行';

		// 轻量轮询没有节点和路由数据，保留上次总览，避免切回时短暂显示零个节点。
		if (detail !== false)
			this.updatePeerTables(peers, routes);

		this.updateDiagnostics(d, devName, linkText, linkTone, bypassWarning);
	},

	updatePeerTables: function(peers, routes) {
		this.kpiPeers.value.textContent = peers.length + ' 个';
		this.kpiPeers.sub.textContent = '直连 ' + peers.filter(UI.direct).length + ' · 中继 ' + peers.filter(UI.relayed).length;
		this.freshnessNode.textContent = '更新于 ' + new Date().toLocaleTimeString();

		// 在线对等节点表
		this.peersHost.replaceChildren(UI.table(
			[ '主机名', '虚拟 IP', '连接方式', '协议', 'NAT 类型', '延迟', '丢包率', '接收流量', '发送流量' ],
			peers.map(function(p) {
				return [
					p.hostname || '—',
					E('span', { 'class': 'et-mono' }, [ UI.text(p.ipv4 || p.cidr) ]),
					UI.connectionTag(p),
					UI.protocolLabel(p.tunnel_proto),
					UI.natLabel(p.nat_type),
					E('span', { 'class': 'et-num' }, [ UI.text(UI.latency(p.lat_ms)) ]),
					E('span', { 'class': 'et-num' }, [ UI.text(UI.loss(p.loss_rate)) ]),
					E('span', { 'class': 'et-num' }, [ UI.text(UI.bytes(p.rx_bytes)) ]),
					E('span', { 'class': 'et-num' }, [ UI.text(UI.bytes(p.tx_bytes)) ])
				];
			}),
			'暂无在线对等节点'
		));

		// 虚拟路由与子网代理表
		this.routesHost.replaceChildren(UI.table(
			[ '目标虚拟 IP', '主机名', '代理子网', '下一跳', '下一跳 IP', '跳数', '路径延迟' ],
			routes.map(function(r) {
				var rawCidrs = Array.isArray(r.proxy_cidrs) ? r.proxy_cidrs : String(r.proxy_cidrs || '').split(',');
				var cidrs = rawCidrs.map(function(s) { return String(s).trim(); }).filter(function(s) { return s && s !== '-'; });
				var hop = /^local$/i.test(r.next_hop_hostname) ? '本机' : (r.next_hop_hostname || '—');
				return [
					E('span', { 'class': 'et-mono' }, [ UI.text(r.ipv4 || r.cidr) ]),
					r.hostname || '—',
					E('span', { 'class': 'et-mono' }, [ UI.text(cidrs.join('、')) ]),
					hop,
					E('span', { 'class': 'et-mono' }, [ UI.text(r.next_hop_ipv4) ]),
					E('span', { 'class': 'et-num' }, [ UI.text(r.path_len) ]),
					E('span', { 'class': 'et-num' }, [ UI.text(UI.latency(r.path_latency)) ])
				];
			}),
			'暂无虚拟路由或代理子网'
		));
	},

	updateDiagnostics: function(d, devName, linkText, linkTone, bypassWarning) {
		var iface = d.iface || {};
		var ac = d.access_control || {};
		// 虚拟网卡实时状态表
		var traffic = this.trafficMeter(iface);
		this.ifaceHost.replaceChildren(UI.table(
			[ '虚拟网卡', '链路状态', '接口 IPv4', 'MTU', '接收速率（累计）', '发送速率（累计）' ],
			[ [
				E('span', { 'class': 'et-mono' }, [ UI.text(devName) ]),
				UI.pill(linkText, linkTone),
				E('span', { 'class': 'et-mono' }, [ UI.text(iface.ipv4 || '—') ]),
				E('span', { 'class': 'et-num' }, [ UI.text(iface.mtu ? String(iface.mtu) : '—') ]),
				E('span', { 'class': 'et-num' }, [ UI.text(traffic.rxRate + '（' + traffic.rxTotal + '）') ]),
				E('span', { 'class': 'et-num' }, [ UI.text(traffic.txRate + '（' + traffic.txTotal + '）') ])
			] ],
			'暂无接口数据'
		));

		// HNAT 旁路与防火墙检查清单
		var checkRows = [
			[ 'HNAT 旁路表（inet tunnel_hnat_bypass）', UI.tag(d.hnat_bypass_table ? '已启用' : '未启用', d.hnat_bypass_table ? 'ok' : 'warn') ],
			[ 'tunnel_bypass 设备规则（' + devName + '）', UI.tag(d.hnat_bypass_covered ? '已匹配' : '未覆盖该网卡', d.hnat_bypass_covered ? 'ok' : 'warn') ],
			[ 'EasyTier 防火墙区域（easytier_ui）', UI.tag(ac.zone_active ? '已生效' : '未生效', ac.zone_active ? 'ok' : 'warn') ]
		];
		ACCESS_KEYS.forEach(function(fullKey) {
			var shortKey = fullKey.replace(/^ac_/, '');
			var enabled = !!ac[shortKey];
			var statusText = !enabled ? '已关闭' : !ac.zone_active ? '未生效' : (shortKey === 'masq' ? '已启用' : '已放行');
			var tone = !enabled ? '' : (ac.zone_active ? 'ok' : 'warn');
			checkRows.push([ api.labels[fullKey], UI.tag(statusText, tone) ]);
		});
		this.checksHost.replaceChildren(UI.table([ '检查项目', '当前状态' ], checkRows, '暂无检查项'));

		// 仅更新快捷探测网段缓存与防火墙状态提醒，绝不触碰用户输入
		if (this.settings) {
			this.settings.updateSubnets(d.local_subnets);
			this.settings.updateBypassWarning(bypassWarning);
			this.settings.updateAccessStatus(ac);
		}
	},

	refreshLive: function() {
		var self = this;
		var req = ++this.statusSeq;
		var detail = this.activeTab === 'overview';
		return api.status(detail).then(function(next) {
			if (req === self.statusSeq) self.applyLiveData(next, detail);
		}, function() {
			if (req === self.statusSeq) {
				self.freshnessNode.textContent = '状态刷新失败，当前显示上次采样数据';
			}
		});
	},

	// 日志按需轮询：仅在「接口与日志」页签激活时拉取
	refreshLogs: function(force) {
		var self = this;
		if ((!this.logsActive && !force) || this.logReloadBtn.disabled)
			return Promise.resolve();
		var req = ++this.logSeq;
		this.logReloadBtn.disabled = true;
		this.logFeedback.textContent = '正在读取日志…';
		return api.logs().then(function(lines) {
			if (req !== self.logSeq) return;
			var content = lines.join('\n') || '暂无运行日志';
			if (self.logPre.textContent !== content) {
				var prevTop = self.logPre.scrollTop;
				self.logPre.textContent = content;
				self.logPre.scrollTop = self.logFollow ? self.logPre.scrollHeight : prevTop;
			}
			self.logFeedback.textContent = '日志更新于 ' + new Date().toLocaleTimeString();
		}, function(err) {
			if (req === self.logSeq)
				self.logFeedback.textContent = err.message;
		}).finally(function() {
			if (req === self.logSeq)
				self.logReloadBtn.disabled = false;
		});
	},

	setLogsActive: function(visible) {
		var self = this;
		if (visible === this.logsActive) return;
		this.logsActive = visible;
		if (!this.pollLogsFn) {
			this.pollLogsFn = function() {
				if (!self.root || !self.root.isConnected) {
					self.setLogsActive(false);
					return Promise.resolve();
				}
				if (document.hidden) return Promise.resolve();
				return self.refreshLogs(false);
			};
		}
		if (visible) {
			this.refreshLogs(false);
			poll.add(this.pollLogsFn, 3);
		}
		else {
			this.logSeq++;
			poll.remove(this.pollLogsFn);
			this.logReloadBtn.disabled = false;
		}
	},

	// 顶栏快捷控制（启动 / 停止 / 重启），仅作用于当前已保存的服务配置
	runServiceAction: function(cmd) {
		var self = this;
		if (this.readonly || this.busy) return Promise.resolve();
		var names = { start: '启动', stop: '停止', restart: '重启' };
		this.statusSeq++;
		this.setBusy(true);
		return api.action(cmd).then(function() {
			notify('已执行' + (names[cmd] || cmd) + '操作。', 'info');
		}, function(err) {
			notify(err ? err.message : '服务操作失败。', 'danger');
		}).finally(function() {
			self.setBusy(false);
			return self.refreshLive();
		});
	},

	// 统一处理 LuCI 标准底部「保存并应用」与「保存」
	saveConfig: function(apply) {
		var self = this;
		if (this.readonly || this.busy) return Promise.resolve();

		var built = this.settings.validateAndBuild();
		if (built.error) {
			this.switchTab('settings');
			if (built.field) this.settings.focusField(built.field);
			notify(built.error, 'danger');
			return Promise.resolve();
		}

		var payload = built.payload;
		this.statusSeq++;
		this.setBusy(true);

		return api.save(payload, apply).then(function() {
			self.settings.committed(payload);
			self.clearDirty();
			notify(apply ? '配置已保存并应用。' : '配置已保存（未重启运行中的 EasyTier 服务）。', 'info');
		}, function(err) {
			if (err && err.committed) {
				self.settings.committed(payload);
				self.clearDirty();
			}
			if (err && err.field) {
				self.switchTab('settings');
				self.settings.setFieldError(err.field, err.message);
				self.settings.focusField(err.field);
			}
			notify(err ? err.message : '保存配置失败。', 'danger');
		}).finally(function() {
			self.setBusy(false);
			return self.refreshLive();
		});
	},

	// LuCI 标准底部「保存并应用」：持久化 UCI 与防火墙，并按启用状态重启/停止服务
	handleSaveApply: function(ev, mode) {
		return this.saveConfig(true);
	},

	// LuCI 标准底部「保存」：持久化 UCI 与防火墙，不重启运行中的服务
	handleSave: function(ev) {
		return this.saveConfig(false);
	},

	// LuCI 标准底部「重置」：重新拉取后端已保存配置并完整还原草稿与脏标
	handleReset: function(ev) {
		var self = this;
		if (this.busy) return Promise.resolve();
		this.statusSeq++;
		this.setBusy(true);
		var detail = this.activeTab === 'overview';
		return api.status(detail).then(function(next) {
			self.enableToggle._setChecked(isOn(next.config && next.config.enabled));
			self.settings.reset(next.config);
			self.clearDirty();
			self.applyLiveData(next, detail);
			notify('已重置为当前已保存的配置。', 'info');
		}, function(err) {
			notify(err ? err.message : '重置配置失败，无法读取当前状态。', 'danger');
		}).finally(function() {
			self.setBusy(false);
			if (!detail && self.activeTab === 'overview')
				return self.refreshLive();
		});
	}
});
