import { readfile, access } from 'fs';
import * as rtnl from 'rtnl';
import { invalid_option } from 'easytier.validate';

// 逐字节套用掩码，保留非整字节前缀，排除默认路由与主机地址。
function network_prefix(addr, mask) {
	let bytes = iptoarr(addr);
	if (length(bytes) != 4 || type(mask) != 'int' || mask < 1 || mask >= 32)
		return null;
	for (let i = 0; i < 4; i++) {
		let bits = mask - 8 * i;
		if (bits <= 0)
			bytes[i] = 0;
		else if (bits < 8)
			bytes[i] &= 255 << (8 - bits);
	}
	return arrtoip(bytes) + '/' + mask;
}

// 只取防火墙 lan 区域中已上线的逻辑接口，不把外网地址填入子网代理。
export function local_subnets(bus, networks) {
	let subnets = [];
	if (!bus)
		return subnets;
	let dump = bus.call('network.interface', 'dump', {});
	for (let iface in (dump?.interface ?? [])) {
		if (!iface.up || index(networks, iface.interface) < 0)
			continue;
		for (let ip in (iface['ipv4-address'] ?? [])) {
			let subnet = network_prefix(ip.address, ip.mask);
			if (subnet && index(subnets, subnet) < 0)
				push(subnets, subnet);
		}
	}
	return subnets;
}

function counter(path, base) {
	return int(trim(readfile(path, 64) ?? '0'), base ?? 10) || 0;
}

// TUN 设备不一定由 netifd 托管，直接读取内核的接口数据。
export function iface_status(name) {
	let iface = { name, present: false, up: false, mtu: 0, ipv4: '', rx_bytes: 0, tx_bytes: 0 };
	if (!name || invalid_option('dev_name', name))
		return iface;
	let path = '/sys/class/net/' + name + '/';
	if (!access(path + 'ifindex'))
		return iface;
	iface.present = true;
	iface.up = !!(counter(path + 'flags', 16) & 1);
	iface.mtu = counter(path + 'mtu');
	iface.rx_bytes = counter(path + 'statistics/rx_bytes');
	iface.tx_bytes = counter(path + 'statistics/tx_bytes');
	let addresses = rtnl.request(rtnl.const.RTM_GETADDR, rtnl.const.NLM_F_DUMP, { family: rtnl.const.AF_INET });
	if (type(addresses) == 'array')
		for (let addr in addresses)
			if (addr.dev == name && (addr.local || addr.address)) {
				iface.ipv4 = addr.local || split(addr.address, '/')[0];
				break;
			}
	return iface;
}
