#!/usr/bin/env bash
# 只收集本机型的 squashfs 镜像和八个自定义 APK，避免误发其他板子的产物。
set -euo pipefail
tree=$(cd "${1:?需要构建目录}" && pwd -P)
out=${2:?需要输出目录}
mkdir -p "$out"
target=$tree/bin/targets/mediatek/filogic
shopt -s nullglob
collect_one() {
	local name=$1
	shift
	if [[ $# != 1 || ! -s $1 ]]; then
		echo "产物缺失、为空或存在多个版本：$name" >&2
		exit 1
	fi
	cp "$1" "$out/$name"
}

device=jcg_q30-pro-mtkuboot-squashfs
for image in sysupgrade factory; do
	collect_one "$device-$image.bin" "$target"/*"$device-$image.bin"
done
for pkg in mtk-hqos-tier tunnel-hnat-bypass easytier luci-app-easytier luci-app-tailscale luci-app-natpierce campus-portal luci-app-campus-portal; do
	# 部分版本在 targets 下保留 packages 链接，只搜索真实的包目录。
	apks=("$tree"/bin/packages/*/*/"$pkg"-[0-9]*.apk)
	if (( ${#apks[@]} == 0 )); then apks=("$target"/packages/"$pkg"-[0-9]*.apk); fi
	(( ${#apks[@]} == 1 )) || { echo "$pkg APK 数量异常" >&2; exit 1; }
	collect_one "${apks[0]##*/}" "${apks[@]}"
done
(cd "$out" && sha256sum -- *.bin *.apk > SHA256SUMS)
