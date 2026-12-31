'use strict';
'require baseclass';
'require rpc';

function declare(method, params) {
	return rpc.declare({ object: 'luci.easytier', method: method, params: params, reject: true });
}

var status = declare('status', []);
var save = declare('save', [ 'config' ]);
var action = declare('action', [ 'action' ]);

var labels = {
	mode: '配置方式', enabled: '启用状态', network_name: '网络名', network_secret: '网络密钥',
	ipv4: '虚拟 IPv4', peer: '对等节点', proxy_network: '子网代理', config_file: 'TOML 文件',
	hostname: '主机名', dev_name: '虚拟网卡名', listener: '监听地址', rpc_portal: 'RPC 地址',
	mtu: 'MTU', latency_first: '延迟优先', use_smoltcp: '用户态网络栈', no_tun: '禁用 TUN',
	disable_p2p: '禁用 P2P', enable_exit_node: '允许作为出口节点',
	disable_ipv6: '禁用 IPv6', disable_encryption: '禁用加密'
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
		service: (saving ? '配置已保存，但服务应用失败。' : '服务操作失败。') + '请查看系统日志。',
		disabled: '请先启用 EasyTier 并保存应用。',
		unreadable: '无法读取 TOML 文件，请检查路径和访问权限。',
		bad_request: '请求参数有误，请检查配置。'
	};
	var message = Object.prototype.hasOwnProperty.call(messages, code) ? messages[code] : '管理服务返回了无效响应。';
	if (result && typeof result.code === 'number') message += '（错误码 ' + result.code + '）';
	var err = new Error(message);
	err.field = field;
	// 服务操作发生在 UCI 提交之后，失败时也要更新密钥占位状态。
	err.committed = saving && code === 'service';
	throw err;
}

return baseclass.extend({
	labels: labels,

	status: function() {
		return status().then(function(data) {
			if (!data || !data.config || typeof data.config !== 'object' || Array.isArray(data.config))
				throw new Error('无法读取 EasyTier 配置，请检查管理服务。');
			return data;
		}, rpcFailure);
	},

	save: function(config) {
		return save(JSON.stringify(config)).then(function(data) { return check(data, true); }, rpcFailure);
	},

	action: function(name) {
		return action(name).then(function(data) { return check(data, false); }, rpcFailure);
	}
});
