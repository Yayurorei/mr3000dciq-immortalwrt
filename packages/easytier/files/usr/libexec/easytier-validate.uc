import { cursor } from 'uci';
import { invalid_option } from 'easytier.validate';

// 只报告字段名，避免将配置地址、密钥等内容写入日志。
function reject(key) {
	warn('EasyTier 配置项无效：' + key + '\n');
	exit(1);
}

let uci = cursor();
let main = uci.get_all('easytier', 'main');
if (!main)
	reject('main');

function check_option(key) {
	let value = main[key];
	if (value != null && (type(value) != 'string' || invalid_option(key, value)))
		reject(key);
}

// list 必须逐项校验，避免把多个地址拼成一个参数或静默忽略空项。
function check_list(key) {
	let values = main[key];
	if (values == null)
		return;
	if (type(values) != 'array')
		reject(key);
	for (let value in values) {
		if (type(value) != 'string' || value == '' || invalid_option(key, value))
			reject(key);
	}
}

check_option('config_server');
check_option('machine_id');
if (main.config_file != null && type(main.config_file) != 'string')
	reject('config_file');
if (main.config_file && main.config_server)
	reject('config_file 与 config_server 不能同时设置');
if (main.machine_id && !main.config_server)
	reject('machine_id 需要同时设置 config_server');

for (let key in ['ac_et_to_lan', 'ac_lan_to_et', 'ac_et_to_wan', 'ac_masq'])
	check_option(key);

// TOML 和远程模式不使用本地网络选项。旧字段继续由启动脚本按原规则处理。
if (!main.config_file && !main.config_server) {
	for (let key in [
		'ipv6', 'external_node', 'default_protocol', 'compression', 'socks5',
		'enable_kcp_proxy', 'disable_kcp_input', 'disable_relay_kcp',
		'proxy_forward_by_system', 'multi_thread'
	])
		check_option(key);

	for (let key in ['exit_node', 'manual_route', 'port_forward', 'relay_network_whitelist'])
		check_list(key);
}
