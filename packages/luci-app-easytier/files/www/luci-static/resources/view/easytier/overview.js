'use strict';
'require view';
'require ui';
'require poll';
'require easytier.api as api';
'require easytier.status as statusView';
'require easytier.sections as sections';

function notify(message, type) {
	ui.addNotification(null, E('p', {}, [ document.createTextNode(message) ]), type || 'info');
}

function isOn(value) {
	return value === '1' || value === 1 || value === true;
}

return view.extend({
	load: function() {
		return api.status();
	},

	render: function(data) {
		if (!document.getElementById('et-style')) {
			document.head.appendChild(E('link', {
				'id': 'et-style',
				'rel': 'stylesheet',
				'href': L.resource('easytier/style.css')
			}));
		}

		var self = this;
		var readonly = !L.hasViewPermission();
		var state = {
			readonly: readonly,
			busy: false,
			sequence: 0,
			hasSecret: isOn(data.config && data.config.network_secret_set),
			localSubnets: Array.isArray(data.local_subnets) ? data.local_subnets.slice() : [],
			savedConfig: data.config || {}
		};

		var topology = statusView.createTopology();
		var diagnostics = statusView.createDiagnostics();
		var summary = statusView.createSummary(function(cmd) {
			return self.runServiceAction(cmd);
		}, readonly);

		var formCtrl = sections.buildMap(data, state, {
			topology: topology,
			diagnostics: diagnostics
		});

		this._et = {
			state: state,
			summary: summary,
			topology: topology,
			diagnostics: diagnostics,
			formCtrl: formCtrl,
			mapNode: null
		};

		// 更新实时监控区与本机网段缓存，绝不触碰编辑中的表单控件。
		this.applyLiveData = function(next) {
			state.savedConfig = next.config || {};
			state.localSubnets = Array.isArray(next.local_subnets)
				? next.local_subnets.filter(function(s) { return typeof s === 'string' && s.trim(); })
				: [];
			summary.update(next);
			topology.update(next);
			diagnostics.update(next);
		};

		// 检查「接口与日志」页签是否处于激活状态，按需启停日志轮询。
		this.syncLogsTab = function() {
			var mapNode = self._et && self._et.mapNode;
			var diagPane = mapNode && mapNode.querySelector('div[data-tab="diagnostics"]');
			diagnostics.setLogsActive(!!(diagPane && diagPane.getAttribute('data-tab-active') === 'true'));
		};

		// 将顶部运行状态区挂载在表单主区块之前，并重新绑定易失的输入框监听（兼容 m.reset() 重绘）。
		this.attachLayout = function(mapNode) {
			self._et.mapNode = mapNode;
			if (!mapNode) return;
			var firstSection = mapNode.querySelector('.cbi-section');
			if (firstSection && firstSection !== summary.el)
				mapNode.insertBefore(summary.el, firstSection);
			else if (!summary.el.parentNode)
				mapNode.appendChild(summary.el);

			if (!mapNode._etTabBound) {
				mapNode._etTabBound = true;
				// cbi-tab-active 默认不冒泡，使用捕获阶段监听并辅以点击兜底。
				mapNode.addEventListener('cbi-tab-active', self.syncLogsTab, true);
				mapNode.addEventListener('click', function(ev) {
					if (ev.target && ev.target.closest && ev.target.closest('.cbi-tabmenu'))
						setTimeout(self.syncLogsTab, 0);
				});
			}

			formCtrl.bindConfigFileInput();
			formCtrl.refreshSecretUI(false);
			self.syncLogsTab();
		};

		this.refreshLive = function() {
			var ctx = self._et;
			if (!ctx.mapNode || !ctx.mapNode.isConnected) {
				poll.remove(self.refreshLive);
				diagnostics.setLogsActive(false);
				return Promise.resolve();
			}
			if (state.busy)
				return Promise.resolve();

			var req = ++state.sequence;
			return api.status().then(function(next) {
				if (req === state.sequence)
					self.applyLiveData(next);
			}, function() {
				if (req === state.sequence)
					summary.stale();
			});
		};

		return formCtrl.map.render().then(function(mapNode) {
			self.attachLayout(mapNode);
			self.applyLiveData(data);

			// 每 5 秒静默刷新顶部状态区、节点/路由表与接口指标。
			poll.add(self.refreshLive, 5);
			return mapNode;
		});
	},

	// 顶部快捷操作（启动 / 停止 / 重启），仅影响当前已保存的服务。
	runServiceAction: function(cmd) {
		var ctx = this._et;
		if (!ctx || ctx.state.readonly || ctx.state.busy)
			return Promise.resolve();

		var names = { start: '启动', stop: '停止', restart: '重启' };
		ctx.state.sequence++;
		ctx.state.busy = true;
		ctx.summary.setBusy(true);

		return api.action(cmd).then(function() {
			notify('已执行' + (names[cmd] || cmd) + '操作。', 'info');
		}, function(err) {
			notify(err.message, 'danger');
		}).finally(function() {
			ctx.state.busy = false;
			ctx.summary.setBusy(false);
			return this.refreshLive();
		}.bind(this));
	},

	// 统一处理 LuCI 标准底部「保存并应用」与「保存」动作。
	saveConfig: function(apply) {
		var ctx = this._et;
		if (!ctx || ctx.state.readonly || ctx.state.busy)
			return Promise.resolve();

		var state = ctx.state;
		var formCtrl = ctx.formCtrl;

		// 仅执行依赖检查与 parse() 校验写回内存数据，避免 map.save() 清空 DOM 销毁顶部状态区或弹出英文 Save error 框。
		formCtrl.map.checkDepends();
		return formCtrl.map.parse().then(function() {
			var built = sections.buildPayload(formCtrl.data.main, state);
			if (built.error) {
				if (built.field)
					formCtrl.focusField(ctx.mapNode, built.field);
				notify(built.error, 'danger');
				return;
			}

			var payload = built.payload;
			state.sequence++;
			state.busy = true;
			ctx.summary.setBusy(true);

			function markCommitted() {
				if (payload.mode === 'uci') {
					state.hasSecret = !!(payload.network_secret || payload.keep_secret);
					formCtrl.refreshSecretUI(true);
				}
			}

			return api.save(payload, apply).then(function() {
				markCommitted();
				notify(apply ? '配置已保存并应用。' : '配置已保存（未重启运行中的 EasyTier 服务）。', 'info');
			}, function(err) {
				if (err && err.committed)
					markCommitted();
				if (err && err.field)
					formCtrl.focusField(ctx.mapNode, err.field);
				notify(err ? err.message : '保存配置失败。', 'danger');
			}).finally(function() {
				state.busy = false;
				ctx.summary.setBusy(false);
				return this.refreshLive();
			}.bind(this));
		}.bind(this), function() {
			// form.JSONMap.save() 已在出错控件和对应标签页上标红提示。
			notify('表单中存在未通过校验的配置项，请检查标红字段后再保存。', 'danger');
		});
	},

	// LuCI 标准底部「保存并应用」：校验表单、写入 UCI 与防火墙并按 enabled 重启/停止服务。
	handleSaveApply: function(ev, mode) {
		return this.saveConfig(true);
	},

	// LuCI 标准底部「保存」：校验表单、写入 UCI 与防火墙配置，不立即重启运行中的服务。
	handleSave: function(ev) {
		return this.saveConfig(false);
	},

	// LuCI 标准底部「重置」：重新拉取后端已保存配置并完整还原表单与状态区。
	handleReset: function(ev) {
		var ctx = this._et;
		if (!ctx || ctx.state.busy)
			return Promise.resolve();

		var state = ctx.state;
		var formCtrl = ctx.formCtrl;
		state.sequence++;
		state.busy = true;
		ctx.summary.setBusy(true);

		return api.status().then(function(next) {
			state.hasSecret = isOn(next.config && next.config.network_secret_set);
			sections.syncModel(formCtrl.data.main, next.config);
			formCtrl.clearTomlFeedback();
			return Promise.resolve(formCtrl.map.reset()).then(function(resetNode) {
				this.attachLayout(resetNode instanceof Node ? resetNode : ctx.mapNode);
				formCtrl.refreshSecretUI(true);
				if (typeof formCtrl.map.checkDepends === 'function')
					formCtrl.map.checkDepends();
				this.applyLiveData(next);
				notify('已重置为当前已保存的配置。', 'info');
			}.bind(this));
		}.bind(this), function(err) {
			notify(err ? err.message : '重置配置失败，无法读取当前状态。', 'danger');
		}).finally(function() {
			state.busy = false;
			ctx.summary.setBusy(false);
		});
	}
});
