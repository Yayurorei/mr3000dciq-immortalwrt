'use strict';

import { readfile, access } from 'fs';
import { connect } from 'ubus';

// 按字节清除主机位，兼容非整字节掩码和同一接口上的多个地址。
function addSubnet(routes, address, mask) {
	let bytes = iptoarr(address);
	let bits = int(mask, 10);
	if (length(bytes) != 4 || !(bits > 0 && bits <= 32))
		return;
	for (let i = 0; i < 4; i++) {
		let remaining = bits - i * 8;
		if (remaining < 8)
			bytes[i] &= remaining <= 0 ? 0 : (255 << (8 - remaining));
	}
	let cidr = join('.', bytes) + '/' + bits;
	if (index(routes, cidr) < 0)
		push(routes, cidr);
}

function localSubnets(capture) {
	let routes = [];
	let bus = connect();
	if (bus) {
		let lan = bus.call('network.interface.lan', 'status', {});
		bus.disconnect();
		for (let addr in (lan?.['ipv4-address'] || []))
			addSubnet(routes, addr.address, addr.mask);
	}
	if (!length(routes)) {
		let reply = capture([ 'ip', '-4', 'addr', 'show', 'dev', 'br-lan' ], 1500, false);
		for (let line in split(reply.text, '\n')) {
			let fields = match(line, /^[[:space:]]*inet[[:space:]]+([0-9.]+)\/([0-9]+)/);
			if (fields)
				addSubnet(routes, fields[1], fields[2]);
		}
	}
	return routes;
}

// TUN 网卡的 operstate 常为 unknown，用 IFF_UP 判断是否已启用。
function ifaceStatus(capture) {
	let base = '/sys/class/net/tailscale0/';
	let iface = {
		exists: !!access(base), up: false, mtu: null, ipv4: [], ipv6: [],
		rx_bytes: null, tx_bytes: null
	};
	if (!iface.exists)
		return iface;

	iface.up = !!(int(trim(readfile(base + 'flags') || '0'), 16) & 1);
	iface.mtu = int(readfile(base + 'mtu'), 10);
	iface.rx_bytes = int(readfile(base + 'statistics/rx_bytes'), 10);
	iface.tx_bytes = int(readfile(base + 'statistics/tx_bytes'), 10);
	let reply = capture([ 'ip', 'addr', 'show', 'dev', 'tailscale0' ], 1500, false);
	for (let line in split(reply.text, '\n')) {
		let fields = match(line, /^[[:space:]]*(inet6?)[[:space:]]+([0-9a-fA-F:.]+\/[0-9]+)/);
		if (fields)
			push(fields[1] == 'inet' ? iface.ipv4 : iface.ipv6, fields[2]);
	}
	return iface;
}

// 只读取已启用的校园网分流规则，页面只得到命中状态和入站端口。
function campusPin(uci) {
	let found = false, port = null;
	uci.foreach('campus_portal', 'pin', (pin) => {
		if (pin.enabled !== '1')
			return;
		if (pin['.name'] !== 'pin_ts' && !(pin.scope === 'output' && pin.match_type === 'fwmark' &&
		    lc(pin.match_value || '') === '0x00080000/0x00ff0000'))
			return;
		found = true;
		let number = int(pin.inbound_udp_port, 10);
		if (number >= 1 && number <= 65535)
			port = number;
		return false;
	});
	return { campus_pin_detected: found, campus_pin_port: port };
}

export function diagnostics(uci, capture) {
	return { local_subnets: localSubnets(capture), iface: ifaceStatus(capture), ...campusPin(uci) };
}

// 整行遮蔽带凭据的日志，避免引号、参数分隔符或自建控制端的密钥格式绕过局部替换。
export function sensitive(text) {
	return !!match(text, /tskey[-_]|auth[-_[:space:]]*key|bearer[[:space:]]|access[-_]?token|private[-_]?key|nodekey:|privkey:/i);
}

export function readLogs(capture) {
	let reply = capture([ 'logread', '-e', 'tailscale' ], 2500, false);
	if (reply.code !== 0)
		return { ok: false, error: 'logs_failed' };
	let lines = [];
	for (let line in split(reply.text, '\n')) {
		if (!line || !match(line, /tailscale/i))
			continue;
		if (sensitive(line) || match(line, /https?:\/\/[^[:space:]]+\/(a|register|auth)\/|login\.tailscale\.com\//i))
			line = '［已隐藏含密钥或授权链接的日志］';
		if (length(lines) == 120)
			shift(lines);
		push(lines, line);
	}
	return { ok: true, lines: lines };
}
