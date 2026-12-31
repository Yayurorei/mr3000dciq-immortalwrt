// 启动脚本和 LuCI 共用同一套规则，直接修改 UCI 也要校验。
// 同时检查嵌入的 NUL，防止 C 字符串截断后绕过后续校验。
export function clean(s) {
	if (type(s) != 'string' || index(s, chr(0)) >= 0 || match(s, /[[:cntrl:]]/))
		return false;
	// C 语言环境的 cntrl 不覆盖 UTF-8 的 C1 控制字符及行、段分隔符。
	for (let i = 1; i < length(s); i++)
		if (ord(s, i - 1) == 194 && ord(s, i) >= 128 && ord(s, i) <= 159)
			return false;
	return index(s, "\u2028") < 0 && index(s, "\u2029") < 0;
}

function port(s) {
	return match(s, /^[1-9][0-9]{0,4}$/) && int(s) <= 65535;
}

export function local_portal(s) {
	return clean(s) && index(s, '127.0.0.1:') == 0 && port(substr(s, 10));
}

function ipv4(s, cidr) {
	let parts = split(s, '/');
	if (length(iptoarr(parts[0])) != 4)
		return false;
	if (length(parts) == 1)
		return !cidr;
	return length(parts) == 2 && match(parts[1], /^(0|[1-9][0-9]?)$/) && int(parts[1]) <= 32;
}

function subnet(s) {
	let nets = split(s, '->');
	return length(nets) <= 2 && ipv4(nets[0], true) &&
		(length(nets) == 1 || ipv4(nets[1], true));
}

function valid_host(host) {
	if (!host)
		return false;
	if (substr(host, 0, 1) == '[')
		return substr(host, -1) == ']' && length(iptoarr(substr(host, 1, length(host) - 2))) == 16;
	if (match(host, /^[0-9.]+$/))
		return length(iptoarr(host)) == 4;
	for (let label in split(host, '.'))
		if (!match(label, /^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/))
			return false;
	return length(host) <= 253;
}

// IPv6 地址须带方括号。监听项也可只填端口。
function endpoint(s, listener, server) {
	if (listener && port(s))
		return true;
	let m = match(s, /^(tcp|udp|ws|wss|wg|quic):\/\/(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9.-]+)(:([0-9]+))?([\/?][^[:space:]]*)?$/);
	return m && (!server || index(['tcp', 'udp', 'ws', 'wss'], m[1]) >= 0) &&
		valid_host(m[2]) && (m[4] ? port(m[4]) : (m[1] == 'ws' || m[1] == 'wss'));
}

function ipv6(s) {
	let parts = split(s, '/');
	return length(iptoarr(parts[0])) == 16 && (length(parts) == 1 ||
		(length(parts) == 2 && match(parts[1], /^(0|[1-9][0-9]{0,2})$/) && int(parts[1]) <= 128));
}

function host_port(s) {
	let m = match(s, /^(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9.-]+):([0-9]+)$/);
	return m && valid_host(m[1]) && port(m[2]);
}

function forward_rule(s) {
	let m = match(s, /^(tcp|udp):\/\/([^\/]+)\/([^\/]+)$/);
	return m && host_port(m[2]) && host_port(m[3]);
}

// 列表逐项检查，只有可选的单值字段可以留空。
export function invalid_option(key, s) {
	if (!clean(s))
		return true;
	switch (key) {
	case 'peer':
	case 'listener': return !endpoint(s, key == 'listener', false);
	case 'proxy_network': return !subnet(s);
	case 'exit_node': return length(iptoarr(s)) != 4;
	case 'manual_route': return !ipv4(s, true);
	case 'port_forward': return !forward_rule(s);
	case 'relay_network_whitelist': return !match(s, /^[A-Za-z0-9._*-]{1,64}$/);
	case 'rpc_portal': return !local_portal(s);
	case 'ac_et_to_lan':
	case 'ac_lan_to_et':
	case 'ac_et_to_wan':
	case 'ac_masq':
	case 'enable_kcp_proxy':
	case 'disable_kcp_input':
	case 'disable_relay_kcp':
	case 'proxy_forward_by_system':
	case 'multi_thread': return s !== '0' && s !== '1';
	}

	if (s === '')
		return false;
	switch (key) {
	case 'dev_name': return !match(s, /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,14}$/);
	case 'mtu': return !match(s, /^[0-9]{4}$/) || int(s) < 1280 || int(s) > 1500;
	case 'ipv4': return !ipv4(s, false);
	case 'ipv6': return !ipv6(s);
	case 'config_server': return !endpoint(s, false, true);
	case 'machine_id': return !match(s, /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
	case 'external_node': return !endpoint(s, false, false);
	case 'default_protocol': return index(['tcp', 'udp', 'ws', 'wss', 'wg', 'quic'], s) < 0;
	case 'compression': return index(['None', 'Zstd', 'Lzo'], s) < 0;
	case 'socks5': return !port(s);
	}
	return false;
}
