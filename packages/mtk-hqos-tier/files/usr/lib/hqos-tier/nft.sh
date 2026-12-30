#!/bin/sh
# 每次只改 QID，保留校园网出口、隧道旁路和所有预留位。
classify() {
	printf '%s counter meta mark set (meta mark & 0xffffffc0) | %s return\n' "$1" "$2"
}

direction_rules() {
	local dir="$1" first="$2" addr="$3" item family port
	echo "chain $dir {"
	# 下载机优先于应用分类，避免其 QUIC 下载进入网页层。
	for item in $low_ips; do
		case "$item" in *[!a-fA-F0-9:./]*) return 1 ;; *:*) family=ip6 ;; *) family=ip ;; esac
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
	local lan low_ips game_ports
	config_get lan main lan br-lan
	config_get low_ips main low_ip
	config_get game_ports main game_port
	case "$lan" in ''|*[!A-Za-z0-9_.:-]*) return 1 ;; esac
	# 在同一事务中替换自有表。先让旁路和 EQoS 处理，再给未分配的包分层。
	echo 'destroy table inet hqos_tier'
	echo 'table inet hqos_tier {'
	direction_rules tier_up 1 saddr && direction_rules tier_down 32 daddr || return 1
	cat <<EOF
	chain forward {
		type filter hook forward priority -140; policy accept;
		meta mark & 0x80 != 0 return
		meta mark & 0x3f != 0 return
		iifname "$lan" oifname != "$lan" goto tier_up
		oifname "$lan" iifname != "$lan" goto tier_down
	}
}
EOF
}
