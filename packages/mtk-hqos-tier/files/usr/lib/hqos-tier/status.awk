# 只输出合法的十进制整数，计数器保留原文，避免大数被舍入。
function uint(value) {
	return value ~ /^(0|[1-9][0-9]*)$/ ? value : "0"
}

# hook_toggle 只允许已知状态进入 JSON。
function hook_state(    path, state) {
	path = root "/hook_toggle"
	state = "unknown"
	if ((getline < path) > 0) {
		if ($1 ~ /^(enabled|1)$/) state = "enabled"
		if ($1 ~ /^(disabled|0)$/) state = "disabled"
	}
	close(path)
	return state
}

# 跳过表头，按 EN、调度方式、MAX、队列编号读取实际归属。
function scheduler(id,    path, en, rate, ids, i) {
	path = root "/qdma_sch" id
	en = rate = 0
	while ((getline < path) > 0) {
		if (NF < 3 || $1 !~ /^[01]$/) continue
		en = $1
		rate = uint($3)
		for (i = 4; i <= NF; i++) {
			if ($i !~ /^(0|[1-9][0-9]?)$/ || $i+0 > 63) continue
			ids = ids (ids == "" ? "" : ",") $i
		}
		break
	}
	close(path)
	printf "{\"en\":%s,\"max_kbps\":%s,\"queues\":[%s]}", en, rate, ids
}

# 驱动读取 qdma_txqN 时会清零计数器，每次查询每个队列只读一次。
function queue(qid, dir, tier,    path, sch, low, high, weight, packets, bytes, drops) {
	path = root "/qdma_txq" qid
	low = high = weight = packets = bytes = drops = 0
	while ((getline < path) > 0) {
		if ($1 == "scheduler:") sch = uint($2)
		else if ($1 == "packet" && $2 == "count:") packets = uint($3)
		else if ($1 == "bytes" && $2 == "count:") bytes = uint($3)
		else if ($1 == "packet" && $2 == "drop:") drops = uint($3)
		else if ($1 == "max") {
			high = uint($3)
			weight = uint($4)
		} else if ($1 == "min") low = uint($3)
	}
	close(path)
	if (sch == "") return
	printf "%s{\"qid\":%d,\"dir\":\"%s\",\"tier\":\"l%d\",\"sch\":%s,", sep, qid, dir, tier, sch
	printf "\"min_kbps\":%s,\"max_kbps\":%s,\"weight\":%s,", low, high, weight
	printf "\"packets\":%s,\"bytes\":%s,\"drops\":%s}", packets, bytes, drops
	sep = ","
}

BEGIN {
	printf "{\"installed\":true,\"active\":%s,\"hook_toggle\":\"%s\",", active, hook_state()
	printf "\"sch_up\":"
	scheduler(2)
	printf ",\"sch_down\":"
	scheduler(3)
	printf ",\"queues\":["
	for (i = 1; i <= 4; i++) queue(i, "up", i)
	for (i = 1; i <= 4; i++) queue(31+i, "down", i)
	print "]}"
}
