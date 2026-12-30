#!/bin/sh
# UCI 用空格连接列表。先挡住换行等非法字符，再逐项核对地址和前缀长度。
valid_ips() {
	case "$1" in *[!0-9a-fA-F:./\ ]*) return 1 ;; esac
	printf '%s\n' "$1" | LC_ALL=C awk '
	function ipv4(addr,    part, i) {
		if (addr ~ /[.]$/ || split(addr, part, /[.]/) != 4) return 0
		for (i = 1; i <= 4; i++)
			if (part[i] !~ /^(0|[1-9][0-9]?[0-9]?)$/ || part[i]+0 > 255) return 0
		return 1
	}
	# 分别统计 :: 两侧的组数，非法分组返回 -1。
	function groups(s,    part, n, i) {
		if (s == "") return 0
		if (s ~ /^:|:$/) return -1
		n = split(s, part, ":")
		for (i = 1; i <= n; i++)
			if (part[i] !~ /^[0-9a-fA-F]+$/ || length(part[i]) > 4) return -1
		return n
	}
	function ipv6(addr,    pos, left, right) {
		# 混合写法末尾的 IPv4 占两个 16 位分组。
		if (index(addr, ".")) {
			if (!match(addr, /[^:]+$/) || !ipv4(substr(addr, RSTART))) return 0
			addr = substr(addr, 1, RSTART-1) "0:0"
		}
		pos = index(addr, "::")
		if (!pos) return groups(addr) == 8
		left = groups(substr(addr, 1, pos-1))
		right = groups(substr(addr, pos+2))
		return left >= 0 && right >= 0 && left + right < 8
	}
	function valid(item,    v6, pos, bits) {
		v6 = index(item, ":")
		pos = index(item, "/")
		if (pos) {
			bits = substr(item, pos+1)
			if (bits !~ /^(0|[1-9][0-9]?[0-9]?)$/ || bits+0 > (v6 ? 128 : 32)) return 0
			item = substr(item, 1, pos-1)
		}
		return v6 ? ipv6(item) : ipv4(item)
	}
	{ for (i = 1; i <= NF; i++) if (!valid($i)) exit 1 }'
}

# 每次只改 QID，保留校园网出口、隧道旁路和所有预留位。
classify() {
	printf '%s counter meta mark set (meta mark & 0xffffffc0) | %s return\n' "$1" "$2"
}

direction_rules() {
	local dir="$1" first="$2" addr="$3" item family port
	echo "chain $dir {"
	# 下载机优先于应用分类，避免其 QUIC 下载进入网页层。
	for item in $low_ips; do
		case "$item" in *:*) family=ip6 ;; *) family=ip ;; esac
		classify "$family $addr $item" "$((first + 3))"
	done
	classify 'meta l4proto { icmp, ipv6-icmp }' "$first"
	for port in sport dport; do
		classify "meta l4proto { tcp, udp } th $port { 22, 53, 123, 11010, 33272, 41641 }" "$first"
		for item in $game_ports; do
			in_range "$item" 1 65535 || return 1
			classify "udp $port $item" "$first"
		done
	done
	for port in sport dport; do
		classify "meta l4proto { tcp, udp } th $port { 6881-6999, 51413 }" "$((first + 3))"
	done
	classify 'meta l4proto udp meta length <= 256' "$first"
	for port in sport dport; do
		classify "meta l4proto { tcp, udp } th $port { 80, 443 }" "$((first + 1))"
	done
	classify '' "$((first + 2))"
	echo '}'
}

nft_plan() {
	local lan low_ips bypass_ips game_ports item family
	config_get lan main lan br-lan
	config_get low_ips main low_ip
	config_get bypass_ips main bypass_ip
	config_get game_ports main game_port
	case "$lan" in ''|*[!A-Za-z0-9_.:-]*) return 1 ;; esac
	valid_ips "$low_ips $bypass_ips" || return 1
	# 在同一事务中替换自有表。先让旁路和 EQoS 处理，再给未分配的包分层。
	echo 'destroy table inet hqos_tier'
	echo 'table inet hqos_tier {'
	direction_rules tier_up 1 saddr && direction_rules tier_down 32 daddr || return 1
	cat <<EOF
	chain forward {
		type filter hook forward priority -140; policy accept;
		meta mark & 0x80 != 0 return
		meta mark & 0x3f != 0 return
EOF
	# 白名单双向直接返回，既不改 QID，也不置 HNAT 旁路位。
	for item in $bypass_ips; do
		case "$item" in *:*) family=ip6 ;; *) family=ip ;; esac
		printf '\t\t%s saddr %s counter return\n' "$family" "$item"
		printf '\t\t%s daddr %s counter return\n' "$family" "$item"
	done
	cat <<EOF
		iifname "$lan" oifname != "$lan" goto tier_up
		oifname "$lan" iifname != "$lan" goto tier_down
	}
}
EOF
}
