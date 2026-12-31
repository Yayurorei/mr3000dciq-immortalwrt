'use strict';
'require baseclass';

/* 双模接入界面共用的选项与诊断文案。 */

var operators = {
	telecom: '电信',
	mobile: '移动',
	unicom: '联通',
	campus: '校园网'
};

var operatorOptions = [
	['', '请选择'],
	['telecom', '中国电信'],
	['mobile', '中国移动'],
	['unicom', '中国联通'],
	['campus', '校园网']
];

var categories = {
	computer: '电脑',
	mobile: '移动'
};

var categoryOptions = [
	['computer', '电脑'],
	['mobile', '移动']
];

var outletState = {
	healthy: { label: '在线', tone: 'ok' },
	suspect: { label: '复核中', tone: 'warn' },
	recovering: { label: '恢复中', tone: 'warn' },
	down: { label: '离线', tone: 'err' },
	wait_link: { label: '无链路', tone: 'muted' },
	wait_address: { label: '待取址', tone: 'warn' },
	authenticate: { label: '认证中', tone: 'warn' },
	verify: { label: '复核中', tone: 'warn' },
	online: { label: '在线', tone: 'ok' },
	network_error: { label: '异常', tone: 'err' },
	backoff: { label: '退避中', tone: 'warn' },
	config_error: { label: '配置异常', tone: 'err' }
};

var tcpModes = {
	round_robin: 'TCP 轮询',
	pcc: 'TCP 会话保持'
};

// 扫描和配置使用射频名，界面同时标出对应的 STA 设备。
var radios = {
	MT7981_1_1: '2.4 GHz · apcli0',
	MT7981_1_2: '5 GHz · apclix0'
};

var encryptions = {
	none: '开放网络',
	psk: 'WPA-PSK',
	psk2: 'WPA2-PSK',
	'psk-mixed': 'WPA / WPA2-PSK',
	sae: 'WPA3-SAE',
	'sae-mixed': 'WPA2 / WPA3'
};

var pinMatchTypes = {
	output: [
		['fwmark', 'fwmark 掩码'],
		['skgid', '进程 GID'],
		['skuid', '进程 UID'],
		['udp_sport', '源 UDP 端口']
	],
	lan: [
		['src_ip', '局域网源 IP'],
		['dst_cidr', '目标网段 (CIDR)'],
		['dst_port', '目标端口 (proto:port)']
	]
};

var pinPresets = [
	{
		key: 'natpierce',
		label: '皎月连',
		data: { name: '皎月连', scope: 'output', match_type: 'skgid', match_value: '6550', sticky_failover: '1', priority: 10, inbound_udp_port: '' }
	},
	{
		key: 'tailscale',
		label: 'Tailscale',
		data: { name: 'Tailscale', scope: 'output', match_type: 'fwmark', match_value: '0x00080000/0x00ff0000', sticky_failover: '1', priority: 20, inbound_udp_port: '41641' }
	},
	{
		key: 'easytier',
		label: 'EasyTier',
		data: { name: 'EasyTier', scope: 'output', match_type: 'skgid', match_value: '6551', sticky_failover: '1', priority: 30, inbound_udp_port: '11010' }
	},
	{
		key: 'zerotier',
		label: 'ZeroTier',
		data: { name: 'ZeroTier', scope: 'output', match_type: 'skgid', match_value: '6552', sticky_failover: '1', priority: 40, inbound_udp_port: '9993' }
	},
	{
		key: 'lan_host',
		label: '局域网设备',
		data: { name: '指定终端', scope: 'lan', match_type: 'src_ip', match_value: '192.168.9.', sticky_failover: '1', priority: 100, inbound_udp_port: '' }
	}
];

var causeText = {
	ok: '正常',
	online: '在线',
	stopped: '已停止',
	pending: '待巡检',
	recovery_verifying: '恢复复核中',
	health_unconfirmed: '状态待确认',
	outlet_transport_failed: '单口不可达（对照出口正常）',
	gateway_unreachable: '上游网关不可达',
	gateway_recovered: '上游网关已恢复',
	portal_offline: '门户未登录',
	portal_online: '门户在线',
	portal_inconsistent: '门户状态与公网探测不一致',
	portal_config_failed: '门户配置读取失败',
	portal_accepted: '认证已接受',
	portal_rejected: '认证未通过',
	portal_unreachable: '门户服务器不可达',
	portal_status_timeout: '门户查询超时',
	portal_status_unreachable: '门户查询不可达',
	portal_status_invalid: '门户响应无效',
	portal_status_identity_mismatch: '门户响应地址不符',
	portal_uid_mismatch: '当前地址仍绑定其他账号，将用本出口账号重新登录',
	portal_login_timeout: '门户登录超时',
	portal_status_fallback: '门户状态连续不可用，尝试一次登录',
	credentials_rejected: '凭据被拒绝，已暂停自动重登',
	session_kicked_cooldown: '短时间内多次被挤下线，暂停自动登录 5 分钟。点击“重登”可立即重试',
	auth_pause_write_failed: '暂停标记保存失败，重启后可能重新尝试认证',
	device_mismatch: '出口绑定设备不符，等待网络接口重新绑定',
	auth_timeout: '认证超时',
	auth_redirect: '认证响应异常跳转',
	auth_http_error: '认证接口 HTTP 异常',
	probe_failed: '公网探测失败',
	ping_no_reply: '探测无响应',
	ping_failed: '探测失败',
	ping_process_timeout: '探测超时',
	tcp_connect_failed: 'TCP 建连失败',
	local_probe_error: '本地探测错误',
	duplicate_upstream_identity: '上游 IP 或 MAC 冲突',
	forwarding_gate_failed: '数据面提交失败',
	forwarding_table_missing: 'nftables 规则表缺失，准备重建',
	forwarding_mark_conflict: '外部 nftables 规则占用高 8 位 mark',
	route_isolation_failed: '出口隔离路由核验失败',
	route_mark_conflict: '外部策略路由占用高 8 位 mark',
	route_policy_conflict: '存在冲突的策略路由优先级或外部默认路由表',
	topology_changed: '网络拓扑或接口列表变化，重新同步',
	bucket_drift: '256 桶分配状态漂移',
	transaction_pending: '存在未完成的数据面事务',
	task_expired: '异步任务超时作废，自动重试',
	generation_budget_low: '本启动周期路由身份配额即将耗尽',
	daemon_status_stale: '守护状态已过期',
	daemon_error: '守护进程异常退出',
	control_routes_verified: '重启热接管校验通过',
	dhcp_recovery: '重新获取地址',
	dhcp_recovery_failed: 'DHCP 重获地址失败',
	link_recovered: '链路地址已恢复',
	wait_link: '等待链路',
	authenticate: '发起认证',
	verify: '验证连通',
	backoff: '退避等待',
	outage_started: '上游共享中断，暂停重拨',
	outage_round: '共享中断复测轮次完成',
	outage_recovered: '出口已恢复',
	outage_suspended: '共享中断计时暂停',
	outage_rearmed: '共享中断自动重启额度已重置',
	outage_persist_failed: '共享中断状态持久化失败',
	outage_reboot: '达到共享中断阈值，执行重启',
	outage_reboot_failed: '重启指令执行失败',
	operator_outage: '同运营商出口均异常',
	pin_failover: '固定出口已故障切换',
	hnat_flushed: '已刷新 HNAT 硬件流表',
	hnat_flush_failed: 'HNAT 硬件流表刷新失败',
	bssid_status_unavailable: '无法读取无线关联状态',
	ssid_status_unavailable: '无法确认当前关联的 SSID',
	ssid_mismatch: '当前关联的 SSID 与配置不一致',
	bssid_mismatch: '当前关联的 BSSID 与目标不一致',
	bssid_lock_failed: '锁定 BSSID 失败',
	bssid_target_missing: '未找到目标 BSSID',
	wifi_recovery: '已发起无线重连',
	wifi_blackhole_recovery: '无线已关联但门户连续不可达，正在断开并重新连接',
	wifi_recovery_failed: '无线重连失败',
	udp_pin_fast_failover_degraded: '缺少 conntrack 工具，UDP 故障切换快速清理已降级',
	audit_drift: '巡检发现规则漂移',
	audit_conflict: '检测到外部规则冲突'
};

var errorText = {
	wireless_reloading: '无线接口正在启动或重载，请等待约 10 秒后重试。',
	hqos_read_failed: '读取硬件流控配置失败，请检查 hqos_tier 的 main 和四级配置。',
	hqos_write_failed: '硬件流控配置写入失败，请检查 UCI 和存储空间。',
	hqos_apply_failed: '硬件流控应用失败，已还原原配置并尝试重新加载。请检查 HNAT、流卸载和队列状态。',
	hqos_restore_failed: '硬件流控应用失败，原配置未能恢复。请立即检查 hqos_tier 和存储空间。',
	invalid_hqos_config: '流控配置不完整或包含未知选项，请重新加载。',
	invalid_hqos_enabled: '请检查硬件流控开关。',
	invalid_hqos_bandwidth: '总下行和总上行带宽都应为 1–1000 Mbps 的整数。',
	invalid_hqos_percent: '预留余量应为 0–50% 的整数。',
	invalid_hqos_bypass_ip: '白名单需要合法的 IPv4、IPv6 地址或 CIDR 网段。',
	invalid_hqos_low_ip: '下载机列表需要合法的 IPv4、IPv6 地址或 CIDR 网段。',
	invalid_hqos_game_port: '游戏 UDP 端口应为 1–65535 的整数。',
	invalid_hqos_tier: '每级保底为 0–100%，封顶为 1–100%，保底不能超过封顶。权重为 1–15，预留描述符为 1–4。',
	invalid_hqos_sum: '上行和下行的四级保底之和各自不能超过 100%。',
	dependencies_missing: '系统缺少必需依赖，请在「系统与诊断」中查看能力状态。',
	invalid_mode: '请选择有线或无线接入模式。',
	wired_parent_required: '有线模式需要选择物理上游接口。',
	invalid_radio: '请选择可用的 2.4 GHz 或 5 GHz 射频。',
	duplicate_radio: '同一频段只能启用一个无线出口，请换频段或停用冲突出口。',
	radio_sta_conflict: '该频段已有其他 STA 配置（即使已停用也会占用 apcli 槽位），请更换频段或先删除已有的第三方无线客户端。',
	wireless_reload_failed: '无线配置重载失败，请检查无线驱动和系统日志后重试。',
	invalid_ssid: '请填写 1–32 字节的 Wi-Fi 名称（SSID）。',
	invalid_bssid: '请填写有效的 BSSID，或留空允许同名热点间漫游。',
	invalid_encryption: '不支持该加密方式，请选择其他热点或核对加密设置。',
	invalid_key: 'Wi-Fi 密码需为 8–63 字节或 64 位十六进制密钥，不能包含控制字符。',
	invalid_hnat_flush: '请检查出口摘除时刷新 HNAT 流表的开关设置。',
	wireless_unavailable: '无线功能不可用，请检查射频配置和驱动。',
	scan_failed: '无线扫描失败，请检查所选射频并稍后重试。',
	invalid_parent: '请选择有效的有线上游接口。',
	unsafe_parent: '仅允许选择非管理类 WAN 接口作为上游。',
	invalid_url: '请填写合法的门户或状态查询地址。',
	invalid_weight: '权重须为 1–100 的整数。',
	invalid_capacity: '带宽容量须为 1–10000 Mbps 的整数。',
	invalid_config: '配置格式无效，请刷新页面后重试。',
	invalid_enabled: '启用状态无效。',
	invalid_id: '标识重复或格式无效。',
	invalid_category: '终端类别无效。',
	invalid_operator: '运营商选项无效。',
	invalid_tcp_mode: 'TCP 分流模式无效。',
	invalid_auto_reboot: '自动重启参数无效。',
	invalid_vpn_only_dst4: 'VPN 专有网段须为合法 IPv4 CIDR（如 192.168.50.0/24）。',
	invalid_pin: '固定出口规则不完整或格式无效。',
	invalid_pin_scope: '固定出口作用域无效。',
	invalid_pin_match: '匹配条件与所选作用域或类型不符。',
	duplicate_pin_priority: '同一作用域下存在重复的优先级数值。',
	pin_outlet_missing: '固定出口所选首选出口不存在。',
	pin_limit: '固定出口规则数量已达上限。',
	account_limit: '账号数量已达上限（32 个）。',
	outlet_limit: '有线模式最多配置 10 个出口，无线模式最多配置 2 个出口。',
	no_outlets: '启用服务前，请至少启用一个已关联完整账号的出口。',
	account_incomplete: '启用出口关联的账号缺少账号名、密码或运营商。',
	duplicate_account_category: '同一账号的相同终端类别不可重复关联多个出口。',
	duplicate_mac: '各出口稳定 MAC 不可重复。',
	invalid_mac: '请填写有效的单播 MAC 地址（不可为全零或多播地址）。',
	invalid_ping_host: '探测目标须为有效的 IPv4 地址。',
	invalid_timing: '探测或超时参数超出允许范围。',
	invalid_backoff: '最大退避时间不可小于初始重试间隔。',
	offload_conflict: '检测到防火墙流量卸载冲突，请关闭 firewall4 流量卸载并检查 nftables flowtable。可保留 MTK HNAT。',
	generation_exhausted: '本启动周期路由身份配额已耗尽，请维护后恢复。',
	conntrack_cleanup_failed: '失效连接清理失败，请查看诊断信息。',
	transaction_busy: '配置事务正在执行，请稍后重试。',
	other_changes_pending: 'LuCI 存在其他未提交更改，请先提交或撤销。',
	session_failed: 'LuCI 登录会话已失效，请重新登录。',
	stage_restore_failed: '暂存回滚失败，请在 LuCI 待应用更改中核对。',
	ownership_conflict: '受管配置被外部修改，请先核查冲突项。',
	object_conflict: '目标网络或防火墙对象与现有配置冲突。',
	preview_stale: '配置已变更，请重新预览。',
	preview_expired: '预览已过期，请重新预览。',
	forwarding_ownership_conflict: 'nftables 规则所有权冲突，请检查系统诊断。',
	forwarding_update_failed: 'nftables 规则提交失败。',
	forwarding_verify_failed: 'nftables 规则回读校验失败。',
	firewall_reload_failed: '防火墙重载失败。',
	daemon_stop_failed: '守护进程停止失败。',
	daemon_start_failed: '守护进程启动失败。',
	service_disabled: '服务尚未启用。',
	invalid_outlet: '指定出口不存在。',
	internal_error: '操作未完成，请核查状态或导出诊断。'
};

return baseclass.extend({
	operators: operators,
	operatorOptions: operatorOptions,
	categories: categories,
	categoryOptions: categoryOptions,
	outletState: outletState,
	tcpModes: tcpModes,
	radios: radios,
	encryptions: encryptions,
	pinMatchTypes: pinMatchTypes,
	pinPresets: pinPresets,
	cause: function(code) { return causeText[code] || errorText[code] || code || '—'; },
	error: function(code, fallback) { return errorText[code] || fallback || errorText.internal_error; },
	warning: function(code) { return errorText[code] || causeText[code] || code || ''; },
	operatorLabel: function(op) { return operators[op] || op || '未设'; },
	categoryLabel: function(cat) { return categories[cat] || cat || '—'; },
	stateInfo: function(state, ready) {
		if (state === 'healthy' || (ready && state === 'online')) return outletState.healthy;
		return outletState[state] || { label: state || '未知', tone: 'muted' };
	},
	matchTypeLabel: function(scope, type) {
		var list = pinMatchTypes[scope] || [];
		for (var i = 0; i < list.length; i++) if (list[i][0] === type) return list[i][1];
		return type || '—';
	}
});
