#!/usr/bin/env bash
# 用法：bash scripts/apply_custom.sh /path/to/immortalwrt
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd -P)
source "$root/scripts/upstream.sh"
cd "${1:?请指定上游源码目录}"
[[ -f scripts/feeds && -f target/linux/mediatek/image/filogic-ext.mk ]] || exit 1
if [[ -d .git && $(git rev-parse HEAD) != "$UPSTREAM_REV" ]]; then
	echo "需要 $UPSTREAM_BRANCH 基座 $UPSTREAM_REV" >&2
	exit 1
fi

# 只处理原版或已完整打过补丁的源码，不强行覆盖不相干的本地改动。
for patch in "$root"/patches/*.patch; do
	if ! git apply --reverse --check "$patch" 2>/dev/null; then
		git apply "$patch"
	fi
done

cp -a "$root/overlay/." .
image=target/linux/mediatek/image
ext=$image/filogic-ext.mk
# 更新有边界的单个片段，保持文件中其他设备的顺序。
sed -i '/^# BEGIN MR3000DCIQ$/,/^# END MR3000DCIQ$/d' "$ext"
{
	echo '# BEGIN MR3000DCIQ'
	cat "$image/jcg_q30-pro-mtkuboot.mk"
	echo '# END MR3000DCIQ'
} >> "$ext"

# 校园网包已随本仓库提交，CI 只认这份快照。按包同步，移除旧版本遗留文件。
mkdir -p package/mr3000dciq files
for pkg in "$root"/packages/*; do
	[[ -f $pkg/Makefile ]] || continue
	rsync -a --delete "$pkg/" "package/mr3000dciq/${pkg##*/}/"
done
cp -a "$root/files/." files/
chmod 0755 files/etc/uci-defaults/99-mr3000dciq-init

# 上游脚本识别本地包为 core，不使用 -f 覆盖本地 EasyTier。
./scripts/feeds update -a
./scripts/feeds install -a
for link in package/feeds/*/{easytier,luci-app-natpierce,luci-app-tailscale,luci-app-easytier}; do
	if [[ -L $link ]]; then unlink "$link"; fi
done
cp "$root/config/mr3000dciq.config" .config
make defconfig

# 依赖变动可能被 Kconfig 静默丢弃或反选，编译前给出明确的冲突项。
while IFS= read -r setting; do
	case "$setting" in
		CONFIG_TARGET_mediatek_filogic_DEVICE_*=y|CONFIG_USE_APK=y|CONFIG_PACKAGE_*=y|CONFIG_MTK_MT_WIFI_DRIVER_VERSION_7673=y|CONFIG_MTK_MT_WIFI_MT7981_20261117=y|CONFIG_MTK_WARP_V2=y|CONFIG_WED_HW_RRO_SUPPORT=y)
			grep -Fxq "$setting" .config || { echo "缺少配置 $setting" >&2; exit 1; } ;;
	esac
done < "$root/config/mr3000dciq.config"
if grep -E '^CONFIG_(TARGET_MULTI_PROFILE|PACKAGE_(ip-tiny|kmod-sched-cake|kmod-ifb|tc-full|tc-tiny|luci-app-eqos|luci-app-turboacc|kmod-mt7915e|nftables-nojson))=[ym]$' .config; then
	echo "发现冲突配置，停止编译" >&2
	exit 1
fi
