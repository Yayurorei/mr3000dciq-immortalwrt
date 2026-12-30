#!/usr/bin/env bash
# 可在 Git Bash、WSL 或 Linux 上手动同步。构建时直接使用仓库中的快照。
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd -P)
src=${1:-${CAMPUS_PORTAL_SRC:-}}
if [[ -z $src ]]; then
	for dir in "$root/../auto_dual_portal/multi-mt7981" /mnt/e/Code/auto_dual_portal/multi-mt7981 /e/Code/auto_dual_portal/multi-mt7981; do
		if [[ -d $dir ]]; then src=$dir; break; fi
	done
fi
[[ -n $src && -d $src ]] || { echo "请指定 multi-mt7981 源目录" >&2; exit 1; }
src=$(cd "$src" && pwd -P)
dest=$root/packages
mkdir -p "$dest"
[[ $src != "$dest" ]] || { echo "源目录不能是本仓库 packages" >&2; exit 1; }
stage=$(mktemp -d "$dest/.portal.XXXXXX")
trap 'rm -rf -- "$stage"' EXIT

# 仅拷贝构建所需的两棵目录，不携带上游仓库、测试数据或工作日志。
pkgs=(campus-portal luci-app-campus-portal)
for pkg in "${pkgs[@]}"; do
	[[ -f $src/$pkg/Makefile && -d $src/$pkg/files ]] || { echo "缺少 $pkg 包源码" >&2; exit 1; }
	mkdir "$stage/$pkg"
	cp -R "$src/$pkg/Makefile" "$src/$pkg/files" "$stage/$pkg/"
	if [[ -f $src/LICENSE ]]; then cp "$src/LICENSE" "$stage/$pkg/"; fi
	# Windows 源文件可能为 CRLF，路由器上的 shebang 必须以 LF 结束。
	find "$stage/$pkg" -type f -exec sed -i 's/\r$//' {} +
done
for pkg in "${pkgs[@]}"; do
	if [[ -e $dest/$pkg ]]; then mv "$dest/$pkg" "$stage/old-$pkg"; fi
	mv "$stage/$pkg" "$dest/$pkg"
done
echo "已从 $src 同步校园网源码"
