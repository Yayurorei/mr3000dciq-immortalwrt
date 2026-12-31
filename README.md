# MR3000D-CIq (512MB) 养老固件工程

本项目用于构建面向 **中国移动 MR3000D-CIq（MT7981B / 512MB RAM / 128MB NAND / MTK NMBM U-Boot）** 的高性能、长期稳定养老固件，基于 **ImmortalWrt 25.12（Linux 6.12 LTS / APK 生态）** 与 **`chasey-dev/immortalwrt-mt798x-rebase`** 锁定基座。

## 项目构成

- `config/`：单机型精准编译配置（`mr3000dciq.config`），仅构建 `jcg_q30-pro-mtkuboot`。
- `patches/`：应用到上游 ImmortalWrt 源码树的内核、DTS 与构建补丁（含 `jcg_q30-pro-mtkuboot` NMBM 分区定义）。
- `packages/`：组件化自定义 OpenWrt 25.12 软件包：
  - `mtk-hqos-tier`：MT7981B 64-QDMA 4 级硬件分层流控组件（纯 `nftables` + 硬件队列调度）。
  - `tunnel-hnat-bypass`：内网穿透（Tailscale / EasyTier / 皎月连）HNAT 旁路策略与防冲突组件。
  - `easytier`：EasyTier `aarch64` 静态二进制打包与 `procd` 服务组件。
  - `luci-app-tailscale` / `luci-app-easytier`：原生 ImmortalWrt 25.12（`rpcd-mod-ucode` + 组件化 JS）Tailscale 与 EasyTier 管理界面。
  - `luci-app-natpierce`：皎月连 `luci-app-natpierce` 及离线 `arm64` 二进制内置打包组件。
  - `campus-portal` / `luci-app-campus-portal`：同步自 `E:\Code\auto_dual_portal\multi-mt7981` 的双模校园网多拨插件（无 CAKE，适配 MT7981B 原生硬件加速与 HQoS）。
- `files/`：固件 rootfs 覆盖配置（首次启动初始化 `uci-defaults`、Sysctl 优化等）。
- `scripts/`：补丁应用、包同步、配置生成与本地构建脚本。
- `.github/workflows/`：GitHub Actions 公开仓库云编译流水线（含磁盘清理、工具链缓存、产物校验与发布）。
- `docs/`：架构设计、分区规范、HQoS 队列规划与开发文档。

## 程序功能

1. **有线/无线全硬件转发**：`mt_wifi 7.6.7.3`（`20261117` MT7981 固件 + SAEnguine 安全补丁）+ `warp` v2（`WED_HW_RRO`）+ `mtk_hnat` + `luci-app-turboacc-mtk`。
2. **4 级硬件分层 HQoS**：基于 MT7981B QDMA 64 队列与纯 `nftables` 位掩码（`meta mark` bit 0–5），实现总宽带 92% 硬件整形、L1 游戏/小包极速保底、L2 网页/1080p 视频保底、L3 常规大流量、L4 后台挤占降权，全硬件转发下 CPU 占用极低。
3. **FullCone NAT**：内置 `kmod-nft-fullcone`，配合 `firewall4` 与校园网多拨 `inbound_stamp` 实现对称回程。
4. **双模校园网多拨（`multi-mt7981`）**：支持有线 MACVLAN 多拨与 MT7981 `mt_wifi` 2.4G/5G 无线双拨，原生 `nftables` 六链分流、3.5s 故障摘除、与 `mtk_hnat` 兼容共存及断口自动清表。
5. **内网穿透三件套开箱即用**：内置 Tailscale、EasyTier、皎月连（含离线 `arm64` 二进制）及 `meta mark |= 0x80` HNAT 旁路保护。

## 使用方法

### 1. 刷机前必做（备份无线校准与 U-Boot）
在现有路由器 SSH 中备份 `Factory`（`mtd3`）与 `FIP`（`mtd4`）至本地电脑：
```sh
dd if=/dev/mtd3 of=/tmp/Factory.bin && dd if=/dev/mtd4 of=/tmp/FIP.bin
```

### 2. GitHub Actions 云编译
1. 推送本仓库至 GitHub 公开仓库。
2. 在仓库 `Actions` 页面选择 **Build MR3000D-CIq Firmware** 手动触发（`workflow_dispatch`），或在推送代码后自动构建。
3. 构建完成后从 Artifacts 下载 `sysupgrade.bin`（系统内升级）、`factory.bin`（MTK U-Boot Web 刷机）及独立 `.apk` 包。

### 3. 本地 Linux / WSL2 编译
```bash
bash scripts/build.sh
```
