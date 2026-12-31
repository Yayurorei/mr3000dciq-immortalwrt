'use strict';
'require baseclass';
'require rpc';

// 仅展示本地错误文案，不把命令输出、请求体或底层异常带入页面。
const errors = {
	invalid_args: '请检查守护进程设置是否完整。',
	invalid_action: '不支持此服务操作。',
	invalid_hostname: '主机名限 63 位字母、数字和连字符，首尾不能是连字符。',
	invalid_server: '控制服务器须为 HTTP 或 HTTPS 地址，不能包含凭据、查询参数或片段。',
	invalid_routes: '请使用网络地址和前缀长度，例如 192.168.1.0/24。多个网段用英文逗号分隔。',
	invalid_exit: '出口节点须为有效的主机名、域名或 IP 地址。',
	exit_conflict: '使用出口节点时不能同时通告本机为出口。允许访问局域网需要先指定出口节点。',
	invalid_key: '预认证密钥格式无效。',
	invalid_tags: '标签用英文逗号分隔，以字母或数字开头，可包含点、下划线和连字符，例如 tag:router。',
	invalid_netfilter: '请选择系统防火墙规则的处理方式。',
	invalid_access: '请检查四项访问控制设置是否完整。',
	missing_lan: '未找到启用的局域网区域（lan），无法设置局域网转发。',
	missing_wan: '未找到启用的外网区域（wan 或 cpwan），无法设置外网转发。',
	firewall_conflict: '专用段名、区域名或 tailscale0 已被其他配置占用。未改动防火墙，请先检查冲突。',
	firewall_pending: '防火墙有尚未提交的更改，请先保存或撤销这些更改。',
	firewall_failed: '无法读取或保存防火墙配置，请检查配置和可用空间。',
	firewall_reload: '配置已保存，但防火墙重载失败。请检查系统日志，修复后再次保存访问控制。',
	logs_failed: '无法读取系统日志。',
	state_dir_failed: '无法创建状态目录，请检查可用空间和目录权限。',
	invalid_port: '端口必须为 1 至 65535 的整数。',
	invalid_fw: '防火墙模式仅支持 nftables 或 iptables。',
	invalid_path: '状态文件必须位于 /etc/tailscale/ 下的已有目录中，不能使用符号链接。',
	uci_failed: '无法保存 Tailscale 配置，请检查 settings 段及可用空间。',
	autostart_failed: '配置已保存，设置开机自启失败。',
	restart_failed: '配置已保存，服务重启失败。',
	apply_failed: '配置已保存，但开机选项设置和服务重启均失败。',
	start_failed: '服务无法启动，请检查守护进程设置。',
	socket_timeout: '等待服务就绪超时，请稍后重试。',
	key_file: '无法安全创建或写入临时密钥文件。',
	key_cleanup: '临时密钥文件清理失败，请立即检查 /tmp/tailscale-authkey.tmp。',
	up_failed: '请检查组网参数、认证状态及控制服务器连接。',
	reauth_required: '更换控制服务器前请先注销当前账号。',
	reset_required: '存在未列出的非默认参数。确认可以恢复默认值后，在高级设置中勾选重置。'
};

const ubusErrors = {
	2: '请求参数或字段类型不正确。',
	3: '找不到对应的 RPC 方法。',
	4: '找不到 Tailscale 管理服务。',
	6: '当前账号没有此操作权限。',
	7: '请求超时，请稍后查看服务状态。',
	10: '与路由器的连接已断开。'
};

// 固定参数顺序。未提供的覆盖项在 JSON 序列化时省略，false 和空字符串仍然保留。
function declare(method, params = []) {
	const call = rpc.declare({ object: 'luci.tailscale', method, params, nobatch: true });
	return async function(values = {}) {
		let reply;
		try {
			reply = await call(...params.map(key => values[key]));
		} catch (e) {
			throw new Error('无法访问路由器，请检查连接和登录状态。');
		}
		if (typeof reply === 'number')
			throw new Error(ubusErrors[reply] || '路由器拒绝了请求。');
		if (!reply || typeof reply !== 'object' ||
		    (method === 'status' ? typeof reply.installed !== 'boolean' : typeof reply.ok !== 'boolean'))
			throw new Error('路由器返回的状态不完整。');
		if (reply.ok === false)
			throw new Error(errors[reply.error] || '命令执行失败，退出码为 ' + reply.code + '。');
		return reply;
	};
}

const service = declare('service', [ 'action' ]);

return baseclass.extend({
	status: declare('status'),
	logs: declare('logs'),
	saveAccess: declare('save_access', [
		'ac_ts_to_lan', 'ac_lan_to_ts', 'ac_ts_to_wan', 'ac_masq'
	]),
	service: action => service({ action }),
	up: declare('up', [
		'accept_routes', 'accept_dns', 'advertise_routes', 'advertise_exit_node', 'hostname',
		'login_server', 'exit_node', 'exit_node_allow_lan_access', 'snat_subnet_routes',
		'advertise_tags', 'shields_up', 'ssh', 'netfilter_mode', 'auth_key', 'reset'
	]),
	savePrefs: declare('save_prefs', [
		'accept_routes', 'accept_dns', 'advertise_routes', 'advertise_exit_node', 'hostname',
		'login_server', 'exit_node', 'exit_node_allow_lan_access', 'snat_subnet_routes',
		'advertise_tags', 'shields_up', 'ssh', 'netfilter_mode'
	]),
	down: declare('down'),
	logout: declare('logout'),
	saveDaemon: declare('save_daemon', [
		'port', 'fw_mode', 'state_file', 'log_stdout', 'log_stderr', 'autostart'
	])
});
