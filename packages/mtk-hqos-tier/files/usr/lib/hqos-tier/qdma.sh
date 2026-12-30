#!/bin/sh
# NETSYS V2 速率单位为 kbit/s，单队列上限 1000000。
HNAT=/sys/kernel/debug/hnat

in_range() {
	case "$1" in ''|*[!0-9]*|0[0-9]*) return 1 ;; esac
	[ "$1" -ge "$2" ] && [ "$1" -le "$3" ]
}

# 先生成完整的写入计划，避免配置错误时只更新了一半队列。
plan_direction() {
	local dir="$1" sch="$2" base="$3" total="$4"
	local tier min max weight resv min_rate max_rate enabled sum=0
	echo "qdma_sch$sch 1 wrr $total"
	for tier in 1 2 3 4; do
		config_get min "l$tier" "min_$dir"
		config_get max "l$tier" "max_$dir"
		config_get weight "l$tier" weight
		config_get resv "l$tier" resv
		in_range "$min" 0 100 && in_range "$max" 1 100 &&
			[ "$min" -le "$max" ] && in_range "$weight" 1 15 &&
			in_range "$resv" 1 4 || return 1
		sum=$((sum + min))
		[ "$sum" -le 100 ] || return 1
		min_rate=$((total * min / 100))
		max_rate=$((total * max / 100))
		# 极低带宽场景下保底整除为 0 时关闭保底开关，封顶至少保留 1 kbit/s。
		[ "$max_rate" -ge 1 ] || max_rate=1
		enabled=0
		[ "$min_rate" -gt 0 ] && enabled=1
		# 调度器、保底开关、保底、封顶开关、封顶、权重、预留描述符。
		echo "qdma_txq$((base + tier - 1)) $sch $enabled $min_rate 1 $max_rate $weight $resv"
	done
}

qdma_plan() {
	local up down percent
	config_get up main upload 100
	config_get down main download 100
	config_get percent main percent 92
	in_range "$up" 1 1000 && in_range "$down" 1 1000 &&
		in_range "$percent" 1 100 || return 1
	plan_direction up 2 1 "$((up * 10 * percent))" &&
		plan_direction down 3 32 "$((down * 10 * percent))"
}

qdma_write() {
	printf '%s\n' "$2" > "$HNAT/$1"
}

qdma_apply() {
	local node value q4=""
	# 先确认是 64 队列布局。只读探测 qid0 和 PPD 的 qid63。
	[ -e "$HNAT/qdma_txq0" ] && [ -e "$HNAT/qdma_txq63" ] &&
		[ -w "$HNAT/qos_toggle" ] || return 1
	while read -r node value; do
		[ -w "$HNAT/$node" ] || return 1
		[ "$node" = qdma_txq4 ] && q4="$value"
	done < "$1"
	[ -n "$q4" ] || return 1
	while read -r node value; do
		qdma_write "$node" "$value" || return 1
	done < "$1"
	qdma_write qos_toggle 1 || return 1
	# 开启后按原计划重写 q4，确保它归属 sch2，不读清队列计数器。
	qdma_write qdma_txq4 "$q4"
}

qdma_stop() {
	local qid up down
	[ -d "$HNAT" ] || return 0
	for qid in 1 2 3 4 32 33 34 35; do
		qdma_write "qdma_txq$qid" "0 0 0 0 0 0 4" || return 1
	done
	# EQoS 独立运行时归还总带宽控制权，不关闭其硬件队列。
	if nft list table inet eqos >/dev/null 2>&1; then
		up="$(uci -q get eqos.config.upload)"
		down="$(uci -q get eqos.config.download)"
		in_range "$up" 1 1000 && in_range "$down" 1 1000 || return 1
		qdma_write qdma_sch2 "1 wrr $((up * 1000))" &&
			qdma_write qdma_sch3 "1 wrr $((down * 1000))"
	else
		qdma_write qos_toggle 0 &&
			qdma_write qdma_sch2 "0 wrr 0" &&
			qdma_write qdma_sch3 "0 wrr 0"
	fi
}
