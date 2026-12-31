# MR3000D-CIq 固件架构与开发规范

## 1. 上游基座与版本锁定

- **上游仓库**：`https://github.com/chasey-dev/immortalwrt-mt798x-rebase`
- **分支**：`25.12`（ImmortalWrt 25.12 / Linux 6.12 LTS / 原生 APK 生态）
- **锁定 Commit**：`907179cbd514dc1eb4e23b9f31908fe651c57e62`（2026-12-29，已包含 `mt_wifi 7.6.7.3` + `20261117` MT7981 固件 + SAEnguine 安全补丁 + `mediatek: hnat: exclude WAN ports from downlink HQoS`）

## 2. 实机硬件与闪存分区契约（不可违背）

基于实机 `cat /proc/mtd`、`ubinfo -a` 及 `mtd4` / `0x07fe0000` 字节实测：
- **SoC / RAM / Flash**：MT7981B（Filogic 820）/ 512MB DDR / 128MB SPI-NAND（`0x08000000`）
- **U-Boot**：`hanwckf` MTK U-Boot（已启用 NMBM，魔数 `NMM0`，`mgmt_start_pb = 960`，尾部保留 64 blocks = 8 MiB）
- **目标机型名**：`jcg_q30-pro-mtkuboot`（派生自 `mt7981b-jcg-q30-pro.dts`）
- **固定分区表**：
  - `bl2`: `0x000000`, size `0x100000` (`read-only`)
  - `u-boot-env`: `0x100000`, size `0x80000`
  - `Factory`: `0x180000`, size `0x200000` (`read-only`, 含 Wi-Fi EEPROM 与 MAC nvmem)
  - `fip`: `0x380000`, size `0x200000` (`read-only`)
  - `ubi`: `0x580000`, size `0x6e80000`（`110.5 MiB = 113152 KiB`，距离 NMBM 管理区起点 `0x7800000` 保留 4 MiB 缓冲）
- **DTS 必选属性**：
  - 删除 `chosen` 下的 `bootargs-append` 与 `rootdisk`
  - 删除 `ubi` 下的 `volumes`（`fit` 卷）
  - 在 `&spi_nand` 开启：`mediatek,nmbm;`、`mediatek,bmt-max-ratio = <1>;`、`mediatek,bmt-max-reserved-blocks = <64>;`
- **镜像输出与兼容性**：
  - `SUPPORTED_DEVICES += jcg,q30 jcg,q30-pro jcg,q30-pro-mtkuboot`
  - `IMAGE_SIZE := 113152k`，产出 `sysupgrade.bin` 与 `factory.bin`

## 3. 全系统 32-bit `fwmark` 位域契约（核心防冲突协议）

所有子系统必须严格遵守位掩码规则，修改自身位段时必须保留其他位段：

```text
bits 31..24 (0xff000000) : campus-portal 多拨出口 mark_id (1..255)
bits 23..16 (0x00ff0000) : Tailscale / 本机服务 fwmark (0x00080000 等)
bits 15..8  (0x0000ff00) : 预留扩展
bit  7      (0x00000080) : MTK HNAT 异常/旁路位（置 1 跳过 HNAT 硬件绑定）
bit  6      (0x00000040) : 预留
bits 5..0   (0x0000003f) : MTK 64-QDMA 硬件队列 QID (0..63)
```

> **红线**：任何 `nftables` 规则修改 `meta mark` / `ct mark` 时，严禁直接赋值覆盖（如 `meta mark set 1`），必须使用按位掩码读写，例如：
> - 写 QID：`meta mark set (meta mark & 0xffffffc0) | <qid>`
> - 置 HNAT 旁路位：`meta mark set meta mark | 0x80`
> 否则会破坏 `campus-portal` 的 `foreign_marks()` 安全审计与出口路由。

## 4. 4 级硬件分层 HQoS 设计（`packages/mtk-hqos-tier`）

利用 MT7981B QDMA 64 个硬件发送队列与独立上下行调度器（`qdma_sch2` 上行、`qdma_sch3` 下行），在 0% CPU 全硬件转发下实现高负载防挤占：

- **总宽带硬件整形**：将 `qdma_sch2`（上行）和 `qdma_sch3`（下行）总速率设为实测宽带的 **92%**，将排队瓶颈拉回路由器硬件队列。
- **队列编号分配**（保留 `qid0` 默认队列、`qid63` PPD 队列、`qid5..30` / `qid36..61` 给 `eqos` 单设备限速槽位）：
  - **L1 极速交互层**（上行 `qid1` / 下行 `qid32`）：`weight=15`，开启 `min_rate`（总带宽 15% 保底），较小 `resv=2`。匹配 DNS(53)、NTP(123)、SSH(22)、游戏/语音 UDP 小包（`length <= 256`）、ICMP、内穿控制面。
  - **L2 网页与 1080p 视频层**（上行 `qid2` / 下行 `qid33`）：`weight=10`，开启 `min_rate`（上行 25%、下行 35% 保底），`resv=4`。匹配 HTTP/HTTPS (80/443 TCP+UDP/QUIC)、常规浏览与视频流。
  - **L3 常规流量层**（上行 `qid3` / 下行 `qid34`）：`weight=4`，`max_rate` 设为总带宽 90%，`resv=4`。匹配未归类普通转发流量。
  - **L4 后台挤占/下载机层**（上行 `qid4` / 下行 `qid35`）：`weight=1`，`max_rate` 设为总带宽 80%，`resv=4`。匹配 BT/PT 常见端口段及用户配置的低优下载机 IP 列表。
- **与 `luci-app-eqos-mtk` 的关系**：保持兼容，通过 UCI 配置 `/etc/config/hqos_tier` 控制；与 `turboacc` 保持 `fastpath=mediatek_hnat` 与 `bind_rate=5` 同步；禁止同时开启 `firewall4` 原生 `flow_offloading` / `flow_offloading_hw`。

## 5. 内网穿透三件套与 HNAT 旁路策略

- **Tailscale + `luci-app-tailscale`**：使用 ImmortalWrt 25.12 原生 `tailscale` 包，配套自研原生 `rpcd-mod-ucode` + 组件化 JS 界面（`packages/luci-app-tailscale`），支持服务启停、一键获取登录链接（AuthURL）、一次性预认证密钥（`0600` 临时文件用完即删，不落 UCI）、子网路由/出口节点/Headscale 配置及节点直连/中继状态监控。
- **EasyTier + `luci-app-easytier`**：`packages/easytier` 直接打包官方 `v2.7.2` `easytier-linux-aarch64-v2.7.2.zip` 静态二进制（免编译 Rust 工具链，节省 45 分钟云编译时间），密钥走 `ET_NETWORK_SECRET` 环境变量并默认创建 `easytier0` 网卡；配套原生 `rpcd-mod-ucode` + 组件化 JS 界面（`packages/luci-app-easytier`），支持常规 UCI 与自定义 TOML 双模式、脱敏密钥保存、子网代理及在线节点/路由实时表。
- **皎月连（Natpierce）**：`packages/luci-app-natpierce` 基于 `natpierce/luci-app-natpierce` `v26.8.22` + 离线内置 `v1.06` `natpierce-arm64-v1.06.tar.gz` 二进制，无需开机联网拉取脚本即可离线启动。
- **HNAT 旁路（`packages/tunnel-hnat-bypass`）**：部署独立 `inet tunnel_hnat_bypass` nftables 表（严格遵守高字节保留规范），在 `prerouting`/`forward`/`output` 阶段对虚拟网卡（`tailscale*`、`easytier*`、`tun*`、`natpierce*`）流量置位 `meta mark set meta mark | 0x80`，防止 HNAT 误卸载虚拟隧道流量造成断流；Tailscale 原生守护进程按 `fw_mode=nftables` 自主维护其 `ts-*` 规则链（使用 `0x00080000/0x00ff0000` 位域，与 `campus-portal` 及 `hqos_tier` 零重叠），而 `luci-app-tailscale` 与 `luci-app-easytier` 本身仅只读展示旁路状态，绝不改写防火墙与 `fwmark`。

## 6. 校园网双模多拨（`multi-mt7981`）集成规范

- 源码独立维护于 `E:\Code\auto_dual_portal\multi-mt7981`，通过 `scripts/sync_campus_portal.sh` 同步至本工程 `packages/campus-portal` 与 `packages/luci-app-campus-portal`（作为原生 25.12 包直接内置编译并产出 `.apk`）。
- 详细接口与双模设计见 `E:\Code\auto_dual_portal\multi-mt7981\docs\MULTI-MT7981-CONTRACT.md`。
