# 工程智慧与原理共识板 (`wise.md`)

> 固化已验证可行的底层共识与避坑经验，跨智能体共享。

## 1. MR3000D-CIq (512MB) 硬件与 NMBM 实测共识
- **设备映射**：MT7981B 版 MR3000D-CIq 对应 `jcg_q30-pro`，实机 `board_name = jcg,q30`，可用内存 `491568 KiB`（512MB 真版）。
- **NMBM 物理实锤**：U-Boot (`mtd4` FIP) 含 `Initializing NMBM`，闪存最后一块 `0x07fe0000` 刻有魔数 `"NMM0"`（`0x304d4d4e`），`mgmt_start_pb = 960`（尾部保留 `1024 - 960 = 64 blocks = 8 MiB`）。
- **安全分区红线**：绝不能直接刷官方无 NMBM 的 `.itb` 固件；必须派生 `jcg_q30-pro-mtkuboot`，启用 `mediatek,nmbm`、`bmt-max-reserved-blocks = <64>`，`ubi` 严格对齐 `0x580000` / `0x6e80000`（上界 `0x7400000` 距 NMBM 管理区 `0x7800000` 保留 4 MiB 安全缓冲），`Factory` (`0x180000`, 2MB) 必须 `read-only`。

## 2. 无线驱动与上游基座选型共识
- **`mtwifi` 优于 `mt76`（针对 512MB + 重无线质量场景）**：`openwrt/mt76` (`mt7915e`) 在 MT7981 上仍存在 TX 队列假死（#1009）、802.11r `key addition failed`（#1098）、锁 20MHz / 下行腰斩（#1223/#1214）及 WO 固件滞后等问题。
- **`chasey-dev 25.12` 优于 `padavanonly 24.10-6.6`**：前者具备 `mt_wifi 7.6.7.3` + `20261117` MT7981 固件 + 完整 SAEnguine 修复（041~064）+ 纯 `nftables` 位掩码 EQoS + 下行 HQoS 排除 WAN 口修复；且皎月连官方已提供 `.apk` 与标准 Makefile，无需强守 24.10 `opkg`。
- **锁版养老原则**：锁定经核验的稳定 Commit `907179cbd514dc1eb4e23b9f31908fe651c57e62`，不盲追滚动 HEAD。

## 3. 全硬件转发 + HQoS + 双模校园网零冲突原理
- **32-bit `fwmark` 互不重叠**：`0xff000000` 归 `campus-portal`，`0x00ff0000` 归 Tailscale/服务，`0x00000080` 归 HNAT 旁路位，`0x0000003f` 归 MTK 64-QDMA 硬件队列 QID。所有外部规则写 `mark` 必须保留高字节 `0xff000000`，以通过 `campus-portal` 的 `foreign_marks()` 审计。
- **严禁混开 `firewall4` Flow Offloading 与 `mtk_hnat`**：两套引擎抢同一个 PPE 硬件会引发断流或 panic。
- **QDMA HQoS 生效前提**：必须将 `qdma_sch2/3` 总限速设为实测宽带的 90%~95%，把瓶颈拉回路由器硬件队列；L1/L2 靠 `min_rate` + 高 `weight` 保底，L4 靠低 `weight` + `max_rate` 压低挤占。
- **校园网 `multi-mt7981` 无 CAKE 共存原则**：移除 `tc`/`sch_cake`/`ifb`，完全依靠底层 `mtk_hnat` + QDMA 硬件流控；出口故障摘除时主动刷新 HNAT 流表，消除 PPE 硬件缓存黑洞。

## 4. 云编译提速与 OpenWrt Makefile 避坑共识
- EasyTier（Rust）与皎月连（闭源）采用官方 `aarch64` 静态二进制打包进原生 OpenWrt 包，避开 45 分钟 Rust 工具链编译与 Runner 爆盘风险；GitHub Actions 必须先清理 Runner 预装大件并启用 Toolchain/`dl` 缓存（且缓存保存须加 `!cancelled()` 防单包报错丢弃整套工具链）。
- **OpenWrt `Build/Prepare` 二次展开红线**：`include/package.mk` 中的 `Build/Prepare` 会经 `$(eval $(call Build/CoreTargets))` 二次展开，recipe 内写 `$$var` 会被二次展开截断（如 `$$bin_path` 变成 `in_path`）；应优先使用无 `$` 的命令（如 `find ... -exec cp {} ... \;`）。
