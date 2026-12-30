#!/usr/bin/env bash
# 用固定对象检出 25.12，避免多次构建随分支移动。
UPSTREAM_URL=https://github.com/chasey-dev/immortalwrt-mt798x-rebase.git
UPSTREAM_BRANCH=25.12
UPSTREAM_REV=907179cbd514dc1eb4e23b9f31908fe651c57e62

checkout_upstream() {
	local tree=$1
	if [[ ! -d $tree/.git ]]; then
		mkdir -p "$tree"
		[[ -z $(ls -A "$tree") ]] || { echo "构建目录非空且不是源码仓库" >&2; return 1; }
		git init -b "$UPSTREAM_BRANCH" "$tree"
		git -C "$tree" remote add origin "$UPSTREAM_URL"
	fi
	if ! git -C "$tree" rev-parse --verify HEAD >/dev/null 2>&1; then
		git -C "$tree" fetch --depth=1 origin "$UPSTREAM_REV"
		git -C "$tree" checkout --detach FETCH_HEAD
	fi
	[[ $(git -C "$tree" rev-parse HEAD) == "$UPSTREAM_REV" ]] ||
		{ echo "源码树版本不同，请换用空的 OPENWRT_DIR" >&2; return 1; }
}
