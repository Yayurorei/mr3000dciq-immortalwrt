#!/usr/bin/env bash
# Linux / WSL2：bash scripts/build.sh。建议在 Linux 文件系统上编译。
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd -P)
source "$root/scripts/upstream.sh"
# WSL 下避免在默认不区分大小写的 Windows 挂载盘上编译。
default_tree=$root/build/openwrt
if [[ -n ${WSL_DISTRO_NAME:-} && $root == /mnt/* ]]; then
	default_tree=$HOME/.cache/mr3000dciq/openwrt
fi
tree=${OPENWRT_DIR:-$default_tree}
jobs=${JOBS:-$(nproc)}
[[ $jobs =~ ^[1-9][0-9]*$ ]] || { echo "JOBS 必须为正整数" >&2; exit 2; }
[[ $(id -u) != 0 ]] || { echo "请用普通用户构建 OpenWrt" >&2; exit 1; }
checkout_upstream "$tree"
tree=$(cd "$tree" && pwd -P)
bash "$root/scripts/apply_custom.sh" "$tree"
make -C "$tree" -j"$jobs" download
if [[ ${SINGLE_THREAD:-false} == true ]]; then
	make -C "$tree" -j1 V=s BUILD_LOG=1 2>&1 | tee "$root/build.log"
else
	if ! make -C "$tree" -j"$jobs" BUILD_LOG=1 2>&1 | tee "$root/build.log"; then
		echo "并发编译失败，自动切换单线程 V=s 输出详细错误日志..." >&2
		make -C "$tree" -j1 V=s BUILD_LOG=1 2>&1 | tee -a "$root/build.log"
	fi
fi

# 先在空目录收集，确保失败时不会用上一次产物生成校验和。
stage=$(mktemp -d "$root/.artifacts.XXXXXX")
trap 'rm -rf -- "$stage"' EXIT
bash "$root/scripts/collect_artifacts.sh" "$tree" "$stage"
mkdir -p "$root/artifacts"
rsync -a --delete "$stage/" "$root/artifacts/"
