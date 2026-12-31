'use strict';
'require baseclass';
'require rpc';

function declare(method, params) {
	return rpc.declare({ object: 'luci.easytier', method: method, params: params, reject: true });
}

var status = declare('status', [ 'detail' ]);
var save = declare('save', [ 'config' ]);
var action = declare('action', [ 'action' ]);
var logs = declare('logs', []);
var checkToml = declare('check_toml', [ 'config_file' ]);

// 表单、校验提示与防火墙检查共用同一套中文名称。
var labels = {
	mode: '配置方式', enabled: '启用状态', network_name: '网络名称', network_secret: '网络密钥',
	ipv4: '虚拟 IPv4', ipv6: '虚拟 IPv6', peer: '初始对等节点', external_node: '公共发现节点',
	proxy_network: '子网代理', config_file: 'TOML 文件路径', config_server: '配置服务器地址',
	machine_id: '机器标识', hostname: '节点主机名', dev_name: '虚拟网卡名', listener: '监听地址',
	rpc_portal: '本地 RPC 端口', mtu: '最大传输单元（MTU）', default_protocol: '默认传输协议',
	compression: '数据压缩算法', socks5: 'SOCKS5 本地端口', exit_node: '出口节点',
	manual_route: '手动路由', port_forward: '端口转发规则', relay_network_whitelist: '中继网络白名单',
	latency_first: '延迟优先', use_smoltcp: '使用用户态网络栈', no_tun: '禁用虚拟网卡（TUN）',
	disable_p2p: '禁用点对点直连', enable_exit_node: '允许本机作为出口节点',
	disable_ipv6: '禁用 IPv6', disable_encryption: '禁用加密',
	enable_kcp_proxy: '启用 KCP 代理', disable_kcp_input: '拒绝 KCP 接入',
	disable_relay_kcp: '禁用 KCP 中继', multi_thread: '启用多线程',
	proxy_forward_by_system: '由系统转发代理流量',
	ac_et_to_lan: '组网访问局域网', ac_lan_to_et: '局域网访问组网',
	ac_et_to_wan: '组网访问外网', ac_masq: '地址伪装'
};

function rpcFailure() {
	throw new Error('无法连接 EasyTier 管理服务，请检查 RPC 权限和网络连接。');
}

function check(result, saving) {
	if (result && result.ok === true) return result;

	var code = result && result.error;
	var field = result && result.field;
	var label = Object.prototype.hasOwnProperty.call(labels, field) ? labels[field] : '配置项';
	var messages = {
		invalid: label + '格式或取值无效。',
		required: '请填写' + label + '。',
		uci: '写入 UCI 配置失败，请检查存储空间和权限。',
		service: (saving ? '配置已保存，但服务应用失败。' : '服务操作失败。') + '请查看运行日志。',
		disabled: '请先启用 EasyTier。',
		unreadable: '无法读取 TOML 文件，请检查路径和访问权限。',
		firewall_conflict: '防火墙配置冲突，请检查同名区域、转发规则和网卡归属。',
		firewall_reload: '防火墙重新加载失败，请检查防火墙配置和系统日志。',
		firewall: '无法更新防火墙规则，请检查防火墙配置和权限。',
		bad_request: '请求参数有误，请检查配置。'
	};
	var message = Object.prototype.hasOwnProperty.call(messages, code) ? messages[code] : '管理服务返回了无效响应。';
	if (result && typeof result.code === 'number') message += '（错误码 ' + result.code + '）';
	var err = new Error(message);
	err.field = field;
	// 服务操作在写入配置之后执行，失败时也应清空已提交的密钥。
	err.committed = saving && (code === 'service' || (result && result.committed === true));
	throw err;
}

return baseclass.extend({
	labels: labels,

	status: function(detail) {
		return status(detail !== false).then(function(data) {
			if (!data || !data.config || typeof data.config !== 'object' || Array.isArray(data.config))
				throw new Error('无法读取 EasyTier 配置，请检查管理服务。');
			return data;
		}, rpcFailure);
	},

	// apply 默认为 true（保存并应用）；传 false 时仅写入 UCI 与防火墙配置而不重启服务。
	save: function(config, apply) {
		var payload = Object.assign({}, config, { apply: apply !== false });
		return save(JSON.stringify(payload)).then(function(data) { return check(data, true); }, rpcFailure);
	},

	action: function(name) {
		return action(name).then(function(data) { return check(data, false); }, rpcFailure);
	},

	logs: function() {
		return logs().then(function(data) {
			if (!data || data.ok !== true || !Array.isArray(data.lines))
				throw new Error('无法读取运行日志，请检查日志服务和访问权限。');
			return data.lines;
		}, rpcFailure);
	},

	check_toml: function(path) {
		return checkToml(path).then(function(data) {
			if (!data || typeof data.ok !== 'boolean' || (!data.ok && !data.message && data.error))
				return check(data, false);
			return data;
		}, rpcFailure);
	}
});
