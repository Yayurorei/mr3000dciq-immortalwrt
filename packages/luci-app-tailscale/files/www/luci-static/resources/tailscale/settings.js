'use strict';
'require baseclass';
'require tailscale.components as C';

// 点选也算手动编辑，避免下一轮状态刷新把刚填的值覆盖掉。
function fill(input, value) {
	input.value = value;
	input.dispatchEvent(new Event('input', { bubbles: true }));
}

function appendSubnet(input, subnet) {
	const routes = input.value.split(/[,，]/).map(route => route.trim()).filter(Boolean);
	fill(input, Array.from(new Set([ ...routes, subnet ])).join(','));
}

// 只在候选项变化时重建按钮，保留键盘焦点和主控设置的禁用状态。
function picker(title, empty, choose) {
	const element = E('div', { 'class': 'ts-field' });
	const buttons = E('div', { 'class': 'ts-row' });
	element.appendChild(C.label('span', title));
	element.appendChild(buttons);
	let previous;

	function update(items) {
		const snapshot = JSON.stringify(items);
		if (snapshot === previous) return;
		previous = snapshot;
		const choices = items.map(([value, label]) => C.button(label, () => choose(value), 'ts-action'));
		buttons.replaceChildren(...(choices.length ? choices : [ C.label('span', empty, 'ts-note') ]));
	}

	return { element, update };
}

function footer(note, title, action, primary) {
	return E('div', { 'class': 'ts-row ts-footer' }, [
		C.label('span', note, 'ts-note'),
		C.button(title, action, primary ? 'ts-primary ts-action' : 'ts-action')
	]);
}

function create(network, daemon, access, connect, saveDaemon, saveAccess) {
	const toggle = { type: 'checkbox' };
	const net = (key, title, opts) => C.field(network, key, title, opts);
	const service = (key, title, opts) => C.field(daemon, key, title, opts);
	const rule = (key, title, note) => C.field(access, key, title, { ...toggle, note });
	const subnets = picker('本机局域网', '未检测到网段，请手动填写', cidr => appendSubnet(network.advertise_routes, cidr));
	const exits = picker('在线出口 · 点击选用', '暂无在线出口', ip => fill(network.exit_node, ip));
	const firewall = C.label('div', '', 'ts-note');

	// 通告路由随连接生效，防火墙的四个开关单独保存。
	const subnetPanel = E('section', { 'class': 'ts-panel' }, [
		C.label('h3', '子网模式与访问控制'),
		E('div', { 'class': 'ts-grid' }, [
			net('advertise_routes', '通告子网路由', {
				placeholder: '192.168.1.0/24', note: '多个网段用英文逗号分隔。应用后，请在管理控制台批准路由，并在下方放行局域网访问。'
			}),
			subnets.element
		]),
		E('div', { 'class': 'ts-switches' }, [
			net('accept_routes', '接收其他节点的路由', toggle),
			net('snat_subnet_routes', '转发子网流量时转换源地址（SNAT）', toggle)
		]),
		C.label('h4', '防火墙访问控制'),
		C.label('div', '独立维护 tailscale_ui 区域，不干扰校园网多拨与硬件流控。启用任一项将允许组网设备访问路由器本机，全部关闭并保存即可移除专用区域。', 'ts-note'),
		firewall,
		E('div', { 'class': 'ts-grid ts-rules' }, [
			rule('ac_ts_to_lan', '允许组网设备访问局域网', '远端设备可访问本机通告的子网，例如家里的文件服务器。'),
			rule('ac_lan_to_ts', '允许局域网访问组网设备', '本地设备可主动访问其他节点及本机已接收的远端子网。'),
			rule('ac_ts_to_wan', '允许组网设备通过本机上网', '本机作为出口节点时需要开启，同时放行已检测到的普通外网和校园网出口。'),
			rule('ac_masq', '开启地址伪装与报文长度调整', '进入组网的流量使用本机虚拟地址，自动调整 TCP 分段大小，减少传输中断。')
		]),
		footer('仅保存以上四项防火墙设置。', '保存访问控制', saveAccess)
	]);

	const advanced = E('details', { 'class': 'ts-advanced' }, [
		C.label('summary', '认证与控制面（高级）'),
		E('div', { 'class': 'ts-grid' }, [
			net('auth_key', '一次性预认证密钥', {
				type: 'password', placeholder: '留空使用浏览器登录', note: '仅用于本次连接，提交后清空。'
			}),
			net('hostname', '主机名', { placeholder: '默认使用系统主机名' }),
			net('login_server', 'Headscale 控制服务器地址', { type: 'url', placeholder: '留空使用 Tailscale 官方服务' }),
			net('advertise_tags', '访问控制标签', { placeholder: '例如 tag:router,tag:home', note: '用英文逗号分隔，自动补上 tag: 前缀。' }),
			net('netfilter_mode', '系统防火墙规则（Netfilter）', {
				choices: [
					[ 'off', '不创建规则（推荐，由本页防火墙控制）' ],
					[ 'nodivert', '仅创建，手动挂接' ],
					[ 'on', '自动创建并启用（与多拨冲突）' ]
				],
				note: '本固件请保持「不创建规则」并使用上方防火墙访问控制；Tailscale 自动规则会创建覆写 fwmark 的 ip mangle 表，触发校园网多拨冲突保护断网。'
			}),
			net('reset', '连接时重置未指定的组网参数', toggle)
		]),
		C.label('h4', '守护进程'),
		E('div', { 'class': 'ts-grid' }, [
			service('port', '监听端口', { type: 'number' }),
			service('fw_mode', '防火墙后端', { choices: [
				[ 'nftables', '新版框架（nftables）' ], [ 'iptables', '传统框架（iptables）' ]
			] }),
			service('state_file', '状态文件', { placeholder: '/etc/tailscale/tailscaled.state' }),
			service('autostart', '开机自启', toggle)
		]),
		E('div', { 'class': 'ts-switches' }, [
			service('log_stdout', '记录标准输出', toggle),
			service('log_stderr', '记录错误输出', toggle)
		]),
		footer('保存后会重启运行中的服务。', '保存守护进程设置', saveDaemon)
	]);

	const exitPanel = E('section', { 'class': 'ts-panel' }, [
		C.label('h3', '出口节点与访问策略'),
		E('div', { 'class': 'ts-grid' }, [
			net('exit_node', '使用出口节点', {
				placeholder: '节点名称或 Tailscale IP，留空停用', note: '使用其他出口时，本机不能同时作为出口。'
			}),
			exits.element
		]),
		E('div', { 'class': 'ts-switches' }, [
			net('advertise_exit_node', '将本机通告为出口节点', toggle),
			net('exit_node_allow_lan_access', '使用出口时仍可访问本地局域网', toggle),
			net('accept_dns', '使用 MagicDNS', toggle),
			net('shields_up', '拒绝其他节点主动连接本机', toggle),
			net('ssh', '启用 Tailscale SSH', toggle)
		]),
		advanced,
		footer('仅应用组网参数。访问控制和守护进程需分别保存。', '应用并连接', connect, true)
	]);

	// 初次放行时默认配合开启地址伪装，尊重用户之后的独立选择。
	let zoneActive = false, manualMasq = false;
	access.ac_masq.addEventListener('change', () => { manualMasq = true; });
	const directions = [ access.ac_ts_to_lan, access.ac_lan_to_ts, access.ac_ts_to_wan ];
	directions.forEach(box => box.addEventListener('change', () => {
		if (zoneActive || manualMasq) return;
		access.ac_masq.checked = directions.some(input => input.checked);
		access.ac_masq.dispatchEvent(new Event('input', { bubbles: true }));
	}));

	// 轮询只刷新快捷选项和提示，字段值统一由主控同步。
	function update(s) {
		zoneActive = !!(s.access_control && s.access_control.zone_active);
		subnets.update((s.local_subnets || []).map(cidr => [ cidr, '一键填入 ' + cidr ]));

		const choices = [];
		for (const peer of Object.values(s.peers || {})) {
			if (!peer.online || !peer.exit_node_option) continue;
			const ip = C.addresses(peer)[0];
			if (ip) choices.push([ ip, C.hostname(peer) + ' · ' + ip ]);
		}
		exits.update(choices);

		const zones = s.wan_zones || [];
		const allowed = s.allowed_wan_zones || [];
		const partial = allowed.length && allowed.length < zones.length;
		firewall.className = s.firewall_conflict || partial ? 'ts-warn' : 'ts-note';
		firewall.textContent = s.firewall_conflict ? '防火墙已有同名配置或其他区域已绑定此网卡，无法直接接管。' :
			'外网区域：' + (zones.join('、') || '未检测到') + '。' + C.campusStatus(s) + '。' +
			(partial ? '当前只放行了 ' + allowed.join('、') + '。请勾选外网访问并保存，以放行全部出口。' : '');
	}

	const element = E('div', { 'class': 'ts-stack' }, [
		subnetPanel, exitPanel
	]);
	return { element, update };
}

return baseclass.extend({ create });
