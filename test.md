# 测试项记录与反馈板 (`test.md`)

> 跨智能体共享的独立验收测试记录，按时间降序排列。

## Tailscale / EasyTier 实机热部署联调与版本缓存优化（2026-12-31 10:08）· PASS

- **MR3000D-CIq（`192.168.1.1`）实机联调**：热部署 `luci-app-tailscale`、`luci-app-easytier` 与 `easytier` 启动组件（`init.d/easytier` + `/usr/libexec/easytier-run`），清理 LuCI 缓存并重启 `rpcd`。
- **实机暴露并修复 1 项性能/超时问题**：`easytier-core --version` 在 MT7981B 上冷启动耗时 `1.38s` 超过原 `1200ms` 超时导致 `version` 返回空串；将 `capture()` 默认超时放宽至 `3000ms` 并新增模块级 `cached_version` 缓存（补齐 `out.seek(0)`）。
- **复测结果**：`ubus call luci.tailscale status` 返回 `installed=true, running=true, hnat_bypass=true, version="1.106.4-2 (OpenWrt)"`（耗时 `0.05s`）；`ubus call luci.easytier status` 返回 `installed=true, hnat_bypass=true, version="2.7.2-2d5d1c9e-20261223"`（首次 `1.39s`，缓存后 `0.01s`）；两套前端 JS/CSS 静态资源 HTTP 返回 `200 OK`，`campus-portal` 双出口持续无干扰在线。

## Tailscale / EasyTier 六项定向复验（2026-12-31 10:02:51）· PASS（6/6）

- **P0-1 / P1-1**：WSL 隔离运行 ARM64 rpcd。只读会话用 `uci.get` 读取 EasyTier 整包或密钥均被拒，`status` 脱敏，授权账号 `save`、`action` 成功。两应用 ACL 均无原始 UCI 读写授权，前端无直接 UCI 调用。
- **P0-2**：捕获的 procd → ubus 注册 JSON 无密钥。内置 `printf` 配合 `umask 077` 生成密钥，目录/文件权限为 `0700/0600`。启动器向替身进程传递环境变量及原参数正确，停止、禁用、切换 TOML 均清理密钥。两脚本语法与 Makefile 安装路径通过。
- **P1-2 / P2-1**：EasyTier RPC 与 init 均接受 `/etc/easytier/config.toml`，拒绝越界、穿越及各级符号链接。Tailscale 首次保存默认状态路径成功，自动创建 `0700` 目录，拒绝越界及符号链接。ucode 编译、执行通过。
- **P2-2**：架构文档已区分原生 Tailscale 的 `fw_mode=nftables`（`0x00080000/0x00ff0000`）与两应用只读查询旁路表的职责。25 个变更及新增文件均无 CRLF。

## Tailscale / EasyTier LuCI 与集成定向验收（2026-12-31 09:57:06）· FAIL

- **P0**：隔离实测仅授予 LuCI 基础及应用只读权限的账号可通过 `uci.get` 读出 EasyTier 测试密钥。另在 `procd` 注册参数中捕获含明文密钥的 `ubus` 命令行参数，`easytier-core` 自身参数无密钥。
- **P1**：两应用的原始 UCI 写权限可绕过 RPC 校验。EasyTier 的 `config_file` 拒绝 `..`，但实测接受并保存指向其他目录的符号链接。
- **P2**：固件未预建 `/etc/tailscale`，目录尚未生成时保存默认状态路径返回 `invalid_path`。两应用仅查询旁路表，原生 Tailscale 仍可能管理自身防火墙规则。
- **通过项**：WSL 隔离运行固件 ARM64 rpcd，两个后端均注册并响应。Tailscale 1.106.4-2 参数核对、0600 临时密钥成功/失败/超时清理、EasyTier 2.7.2 实际 CLI JSON 脱敏、默认网卡匹配、5 秒轮询保留草稿、Shell/JS/JSON 与 postinst 展开均通过，23 文件 0 CRLF。未整包构建、上机部署或实测 Argon 渲染。

## MR3000D-CIq 2 小时高强压测 + 2.4G 关闭 EDCCA 对比验证（2026-12-31 07:32~09:32）· PASS

- **过夜稳态加测（01:31~07:26，近 6 小时）**：2.4G/5G 双出口全程 **0 掉线、0 黑洞、0 事件**，100% 稳定在线。
- **2.4G 射频排查与优化**：寄存器实测确认 2.4G 原已达 Factory EEPROM 满载上限（`23.5 dBm`、`TxPower=100`、`SKUenable=0`）；解除 CN `-66 dBm` EDCCA 能量检测退避（`CountryCode=AU` + `EDCCAEnable=0`）。
- **2 小时压测指标（7203s / 460 采样 / 累计芯片硬转发 73.2 GB）**：
  - **全时段零断网**：`both_offline_ticks = 0/460`（**100.00% 持续联网**）；2.4G 黑洞频次从 6 次/小时降至 **4.5 次/小时**（9 次/2h），早高峰 5G 遭遇 4 次黑洞，**13/13 全部自动 `wifi_blackhole_recovery` + `release_sent` 秒级回池**（2.4G 在线率 96.52%，5G 在线率 98.48%）。
  - **硬件流控与系统**：L1 游戏队列 `q1`（11,007 包）与 `q32`（61,093 包）全程 **0 丢包**；上传满载游戏 `p50=37.7ms / p95=70.2ms`（与轻载 `37.0ms` 持平）；`q4_sch0_ticks=0`；Load max `1.10`，可用内存最低 `282.7 MB`，温度 `48~63°C`。

## MR3000D-CIq 1 小时多场景实机压力测试（2026-12-31 00:46~01:46）· PASS

- **测试条件**：`hqos_tier` 设为 `download=100, upload=100, percent=85`（`↓85M / ↑85M`），启用 HNAT `all_entry` 真实流量统计（3s 采样）与 `99-hqos-tier` `q4` 热插拔防护；4 场景 6 分钟循环满载（下载/上传/双向/轻载）+ 1080p 分段拉流 + 公网直连 UDP:123 L1 游戏探测，共 231 次 15s 采样、累计芯片硬件转发 **35.7 GB**（峰值 `↓88.8M / ↑89.23M`）。
- **系统与硬件流控**：`q1`（14,376 包）与 `q32`（47,800 包）**L1 游戏队列 0 丢包**；`q2`/`q33` 正常整形限流（0.31%/0.10%）；`q4_sch0_ticks=0`；Load max `1.13`，可用内存最低 `287.7 MB`，芯片温度 `52~61°C`，零内核异常/OOM。
- **游戏与视频体验**：上传满载游戏 `p50=36.6ms / p95=74.4ms / jitter=13.6ms`（与轻载 `33.5ms` 基本持平）；下载/双向满载 `p50=46.2~47.1ms`（偶发抖动主因 2.4G 黑洞切换前 10s 探测窗口）；1080p 视频 847 个 3MB 分段均速 `10.56~31.79 Mbps`（与 HTTPS 下载同属 L2 同级竞争，15 次 `code=0` 失败集中在 2.4G 切换瞬间）。
- **无线双拨与黑洞自愈**：5G (`apclix0`) 全程 **231/231（100%）在线零掉线**；2.4G (`apcli0`，宿舍同频 PER ~23%) 遭遇 6 次校园网 AP 静默黑洞，**6/6 全部自动触发 `wifi_blackhole_recovery` + `release_sent` 并在 ~6 秒重连回池**（全程 5G 无缝兜底，`gen 8→14`，零 8~10 分钟 DHCP 卡死、零 `AutoConnect` 误杀）。

## 无线双拨 5 P0 + 4 P1 实机压测验收（2026-12-30 23:54）· PASS

- **热重启无损接管**：`campus-portal restart` 前后 `generation.used=7 (+0)`、`AutoConnect +0`、`hnat_flushed +0`，双路保持 50%/50% 在线。
- **18s 8 线程双路满载 + 并发扫描压测**：`apcli0 (41 Mbps) + apclix0 (51 Mbps) = 92 Mbps` 持续吞吐；压测中并发 `scan`（9 AP）与 `config`（`ready=true`）正常；全程 `LinkDown +0`、`hnat_flushed +0`、`AutoConnect +0`、`failures=0`，负载 `0.46~0.58`，剩余内存 `307 MB`。
- **HQoS 白名单与校验**：`hqos_save` 写入 `bypass_ip=["192.168.1.100"]` 在 `nft` `forward` 链生效并实测命中，`percent=10` 准确拦截；压测中观察到 `ifup` 后 `q4` 偶发被内核驱动切回 `sch0`（重载流控即归位 `sch2`），记入后续观察项。

## mtk-hqos-tier 1.1.0 与融合热修实机烟雾验证（2026-12-30 23:12）· PASS（简化流程）

- **静态检查**：`sh -n`（`hqos-tier-ctl`、`qdma.sh`、`nft.sh`、`init.d/hqos-tier`）全通过，0 CRLF。
- **MR3000D-CIq 实机验证**：`/usr/sbin/hqos-tier-ctl reload` 与 `status-json` 实测返回严格 JSON（`active=true, hook_toggle="enabled", sch_up=[1,2,3,4]@160000kbps, sch_down=[32,33,34,35]@96000kbps`），`q4` 稳定归位 `sch2`；`table inet hqos_tier` 规则正常生效，与 `campus-portal hqos_status` 端到端联调通过。

## T6 公开仓库 GitHub Actions 云编译验收（2026-12-30 19:55）· PASS

- **Run `#52733754752`**（commit `5cca666`，[Actions Run](https://github.com/Yayurorei/mr3000dciq-immortalwrt/actions/runs/52733754752)）：**全绿 SUCCESS**，总耗时约 66 分钟（含首次全量工具链与下载缓存保存）。
- **产物与本地 `SHA256SUMS` 核验（8/8 OK）**：
  - `jcg_q30-pro-mtkuboot-squashfs-factory.bin`（37.25 MB，`UBI` 镜像，远小于 `110.5 MiB` 分区上限）
  - `jcg_q30-pro-mtkuboot-squashfs-sysupgrade.bin`（35.08 MB）
  - 6 个独立原生 `.apk`：`campus-portal-2.2.0_p7981-r1.apk`、`luci-app-campus-portal-2.2.0_p7981-r1.apk`、`easytier-2.7.2-r1.apk`、`luci-app-natpierce-26.8.22-r1.apk`（含离线 `arm64` 二进制）、`mtk-hqos-tier-1.0.0-r1.apk`、`tunnel-hnat-bypass-1.0.0-r1.apk`。
- **缓存验证**：`dl/` 与 `toolchain` 缓存均成功保存，二次调优编译预计缩短至 10–25 分钟。

## T6 云编译首轮排错记录（2026-12-30 18:46）

- **Run `#52722119478`**：工具链、Linux 6.12 内核、`mt_wifi 7.6.7.3`、`mtk_hnat`、`warp`、`mtk-hqos-tier`、`tunnel-hnat-bypass`、`easytier`、`tailscale`、`campus-portal`、`luci-app-campus-portal` 全部一次编过；仅倒数第二个包 `package/mr3000dciq/luci-app-natpierce` 失败。
- **定位根因**：`Build/Prepare` 在 OpenWrt `include/package.mk` 中经 `$(eval $(call Build/CoreTargets))` 二次展开，导致 `bin_path="$$(find ...)"` 与 `$$bin_path` 被二次展成空串与 `in_path`。
- **修复与加固**：改用零 `$` 符号的 `find ... -exec cp {} ... \;`；`scripts/build.sh` 增加 `BUILD_LOG=1` 与失败自动 `-j1 V=s`；Workflow 缓存保存改为 `!cancelled()` 避免失败丢弃工具链缓存。

## 定向复验报告（2026-12-30 17:32，独立 Reviewer）

- **总体结论**：**PASS（4/4 P1 + 4/4 P2 全部通过，0 个遗留阻塞项）**。仅针对本轮修复项定向复验，未重复测试前序已通过且未改动内容；当前可直接提交并进入 **T6 公开仓库 GitHub Actions 云编译实测**。
- **P1 复验结果**：
  - [x] **P1-1 (`hqos-tier-ctl`)：PASS** — `start_tier()` 已校验 `$HNAT/hook_toggle`（对照上游锁定 Commit 补丁 `999-zzz-5103`，stdout 精确输出 `enabled`/`disabled`），同步 `turboacc.config.fastpath_mh_bind_rate=5` 到 UCI 并向 `$HNAT/hnat_setting` 写入 `1 5`（WSL BusyBox root 实测 `0444` 节点 `[ -w ]` 为真）；`sh -n` / `busybox ash -n` 与双场景 Mock 实测均通过。
  - [x] **P1-2 (`mtk-hqos-tier/Makefile`)：PASS** — `DEPENDS` 已改为 `+nftables-json +kmod-mediatek_hnat +flock`，已移除冲突的 `+mtkhqos_util`。
  - [x] **P1-3 (`luci-app-natpierce/Makefile`)：PASS** — `Build/Prepare` 先解压到 `nat-bin` 再 `find` 定位拷贝 `natpierce`（WSL 实测带/不带 `./` 前缀归档均通过）；已补充纯离线 `postinst`（仅清 LuCI 缓存并 `HUP rpcd`，无联网动作，`sh -n` / `busybox ash -n` 通过）。
  - [x] **P1-4 (`scripts/apply_custom.sh`)：PASS** — 冲突拦截正则已补入 `tc-tiny` 与 `luci-app-eqos`，WSL 实测 9 项冲突包全命中且不误伤 `*-mtk`/`nftables-json`/`ip-full`；`bash -n` 通过。
- **P2 复验结果**：
  - [x] **P2-1 (`qdma.sh`)：PASS** — 已加入 `[ "$max_rate" -ge 1 ] || max_rate=1` 下限保护并按 `[ "$min_rate" -gt 0 ]` 决定 `enabled`；WSL `busybox ash` 极低带宽（`1M @ 5%, min=1%, max=1%`）实测输出 `qdma_txq1 2 0 0 1 1 15 2` / `qdma_txq2 2 1 1 1 5 10 4`；`sh -n` / `busybox ash -n` 通过。
  - [x] **P2-2 (`hqos-tier-ctl status` & `tunnel-hnat-bypass`)：PASS** — `status` 已改展示 `hook_toggle` 与 `qdma_sch2/3`；`tunnel-hnat-bypass` 已补 `+flock` 依赖及 `/var/lock/tunnel-hnat-bypass.lock` 串行锁，`sh -n` / `busybox ash -n` 通过。
  - [x] **P2-3 (`config/mr3000dciq.config`)：PASS** — 已勾选 `CONFIG_PACKAGE_luci-i18n-base-zh-cn=y` 与 `CONFIG_PACKAGE_luci-i18n-firewall-zh-cn=y`。
  - [x] **P2-4（文档、`LICENSE` 与 0 CRLF）：PASS** — `README.md` 与 `docs/architecture.md` 已统一为 `luci-app-natpierce`（`natpierce-pack` 残留为 0）；`packages/{campus-portal,luci-app-campus-portal}/LICENSE` 与 `multi-mt7981/LICENSE` 内容一致；本次全部 12 个涉及文件均为 **0 CRLF** 且带末尾 LF（全仓仅 `AGENTS.md` 仍为 CRLF）。

## 集成验收审查报告（2026-12-30 17:16，独立 Reviewer）

- **总体结论**：**有条件通过（0 个 P0 阻断项，4 个 P1 建议修后上云，4 个 P2 优化项）**。核心分区安全、32-bit `fwmark` 零冲突、4 级硬件 HQoS 逻辑与云编译流水线主干扎实，修复 3~4 处 P1 细节后可直接进入 **T6 公开仓库 GitHub Actions 云编译实测**。

### 复用前序有效验收证据（遵守 `AGENTS.md` 第 2/11 条，未重复运行/下载）
- [x] **前序 PASS-1**：`patches/010-filogic-hardware-eqos.patch` 针对锁定基座 `907179cbd514dc1eb4e23b9f31908fe651c57e62` 的 6 个上游文件正向应用与反向检查通过（前序 Codex Reviewer 实测）。
- [x] **前序 PASS-2**：EasyTier `v2.7.2`、`luci-app-natpierce` `v26.8.22`、`natpierce-arm64` `v1.06` 三个官方归档 SHA256 与静态 AArch64 ELF 匹配（前序 Codex Reviewer 实测）。
- [x] **前序 PASS-3**：`campus-portal` 与 `luci-app-campus-portal` 在 `E:\Code\auto_dual_portal\multi-mt7981`（`e49011f`）全绿验收（38/38 单测 + 前端静态 + 0 CRLF + fwmark 260/260 放行）；本轮仅核对集成配置、依赖及同步一致性。

### 本轮 T1~T5 实测验收结果
- [x] **T1 - DTS 与分区安全审计：PASS（0 P0）**
  - 对照上游 `target/linux/mediatek/dts/mt7981b-jcg-q30-pro.dts` 及 `dts-ext/mt7981b-h3c-magic-nx30-pro-mtkuboot.dts`：本工程 `mt7981b-jcg-q30-pro-mtkuboot.dts` L2 直接 `#include "../dts/mt7981b-jcg-q30-pro.dts"`（原文件 L3 含 `/dts-v1/;`），经 `cpp` 展开后无重复头或语法冲突。
  - `memory@40000000` 精确覆盖为 512 MiB (`0x20000000`)；`chosen` 已删 `bootargs-append` 与 `rootdisk`；`&spi_nand` 命中原 `spi_nand: flash@0` 并正确开启 `mediatek,nmbm`、`bmt-max-ratio = <1>`、`bmt-max-reserved-blocks = <64>`；`&ubi` 覆盖 `0x580000 / 0x6e80000`（`113152 KiB`，末端 `0x7400000` 距 NMBM 管理区 `0x7800000` 保留 4 MiB 缓冲）并 `/delete-node/ volumes;`；`Factory (0x180000, read-only)` 及 `bl2/u-boot-env/fip` 零破坏。
  - `jcg_q30-pro-mtkuboot.mk`：`IMAGE_SIZE := 113152k` 字节对齐，`SUPPORTED_DEVICES` 覆盖 `jcg,q30` / `jcg,q30-pro` / `jcg,q30-pro-mtkuboot`，无 `kmod-mt7915e` 等冲突驱动；上游 `filogic-ext.mk` 结尾为 LF，注入无粘行风险；上游 `platform.sh` 正确命中默认 `nand_do_platform_check`/`nand_do_upgrade`（不误走 FIT 校验）；`02_network` 已补 `jcg,q30-pro-mtkuboot`；`wifi-dats` `l1profile.dat` 按 `MT7981` 固定 `EEPROM_offset=0x0`，无 `board_name` 遗漏。
- [x] **T2 - 32-bit `fwmark` 位域零冲突与 nftables 语法审计：PASS（全绿实测）**
  - 位掩码与优先级链路：`tunnel_hnat_bypass` (`-160`, `| 0x80`) → `eqos` (`-150`, `& 0x80 == 0` 后写 `qid 5..30 / 36..61`) → `campus_portal` (`-145`, 仅读写 `0xff000000`) → `hqos_tier` (`-140`, 跳过 `0x80` 与 `0x3f != 0` 后写 `qid 1..4 / 32..35`)。64-QDMA 队列零重叠（`qid0` 默认、`qid63` PPD、`qid31/62` 空闲）。
  - WSL2 内核实测：`busybox ash` 渲染 `hqos_tier` 与 `tunnel_hnat_bypass`（含无 CIDR 与双栈 CIDR）经 `nft -c -f` 语法校验通过，空列表不生成非法空集合 `{}`；实载内核后 `nft -j list table` 经 `campus-portal` 同款 `preserves()` 审计：`hqos_tier` **30/30 PASS**、`tunnel_hnat_bypass` **32/32 PASS**、`eqos` **2/2 PASS**。
- [x] **T3 - 4 级硬件 HQoS 与旁路脚本质量审查：PASS（含 P1-1、P2-1、P2-2）**
  - WSL `sh -n`（dash）与 `busybox ash -n` 对全量 9 个路由器端 POSIX 脚本检查 **9/9 PASS**。
  - `qdma_plan` 实测渲染默认 `50/500M @ 92%`：`qdma_sch2 1 wrr 46000`、`qdma_sch3 1 wrr 460000`、`qdma_txq1..4` 与 `qdma_txq32..35` 参数全部合法；具备先 `nft -c -f` 预检、跨 `eqos` 共享 `flock` 锁、幂等 `destroy table`、停用归还 EQoS 调度器及 `hotplug.d/net`（`$ACTION`/`$INTERFACE` + stopped 哨兵）保护。
- [x] **T4 - 包定义、config 冲突与 APK 兼容性审查：PASS（含 P1-2、P1-3、P2-3）**
  - 6 个包 `PKG_VERSION` 全部符合 APK 规范（`campus-portal` / `luci-app-campus-portal` 在 `CONFIG_USE_APK=y` 自动转 `2.2.0_p7981-r1`）。
  - 上游核实：`include/download.mk` 原生支持 `PKG_SOURCE_URL_FILE`；`include/unpack.mk` 解压路径与 `luci-app-natpierce@v26.8.22` 目录树一致；`scripts/package-metadata.pl` L182-200 证实 `hnat-detect` 的 `+ip` 在 `ip-full=y` 时不会拉入 `ip-tiny`；`firewall4` 上游已直连 `+kmod-nft-fullcone +nftables-json`；`flock` 及 25.12 feeds 中的 `luci-theme-argon`、`luci-app-upnp`、`tailscale` 均存在。
  - `mr3000dciq.config` 单机型拼写正确，无 `kmod-sched-cake`/`kmod-ifb`/`tc-full`/`luci-app-eqos`/`luci-app-turboacc`/`kmod-mt7915e`/`ip-tiny`/`nftables-nojson` 冲突；`99-mr3000dciq-init` 已关闭 `flow_offloading*=0` 并禁用 `mtkhqos`；`campus-portal` 两包业务文件与 `E:\Code\auto_dual_portal\multi-mt7981` **0 字节差异**，依赖齐全。
- [x] **T5 - 脚本与 GitHub Actions CI 流水线审计：PASS（含 P1-4、P2-4）**
  - WSL `python3 yaml.safe_load` 校验 `.github/workflows/build-mr3000dciq.yml` **PASS**；WSL `bash -n` 校验 `scripts/*.sh` **5/5 PASS**。
  - 磁盘清理（`>= 45 GiB` 硬校验）、锁定 Commit 一致性、权限最小化、缓存键策略、`collect_artifacts.sh` 镜像与 APK 命名模式（对照上游 `include/package-pack.mk` `$(1)-$(VERSION).apk`）均一致。
  - 全仓库 CRLF 扫描：所有构建脚本、patch、Makefile、DTS、config、init.d/hotplug/uci-defaults、workflow 均为 **0 CRLF**（仅 `AGENTS.md` 存在 CRLF 且缺末尾 LF）；核心文件中文注释完整清晰。

### 问题清单（按严重度排序）

- **P0（阻断项）**：无。
- **P1（建议进入 T6 云编译前修复）**：
  1. **P1-1 (`packages/mtk-hqos-tier/files/usr/sbin/hqos-tier-ctl#L20-L26`)**：与 `turboacc` 同步不完整。仅校验了 `turboacc.config.fastpath == mediatek_hnat` 与 fw4 流卸载，但未同步/校验 `fastpath_mh_bind_rate=5`（架构文档 §4 要求同步，若保留配置升级或用户重置 TurboACC 会回退为 `30`）及内核 `hook_toggle` 状态。
  2. **P1-2 (`packages/mtk-hqos-tier/Makefile#L14`)**：依赖声明偏差。`DEPENDS:=+nftables-json +mtkhqos_util +flock` 漏写了实际必需的 `+kmod-mediatek_hnat`，却依赖了本包从未调用且在 `99-mr3000dciq-init#L3` 必须强行 `disable` 的 `+mtkhqos_util`（独立安装 `.apk` 时会拉入冲突的 16 队列初始化服务）。建议改为 `+nftables-json +kmod-mediatek_hnat +flock`。
  3. **P1-3 (`packages/luci-app-natpierce/Makefile#L42`)**：离线二进制解压对归档成员前缀敏感。`tar -xzf $(DL_DIR)/$(NAT_ARCHIVE) -C $(PKG_BUILD_DIR) natpierce` 显式按成员名 `natpierce` 提取；若归档内条目为 `./natpierce`（上游 `upgrade.sh` 用无过滤 `tar -xzvf` 兼容两种形式），GNU tar 会在云编译 `Build/Prepare` 阶段报 `Not found in archive`。建议解压到临时子目录后再定位拷贝 `natpierce`（或确认成员名确无 `./` 前缀）。
  4. **P1-4 (`scripts/apply_custom.sh#L55`)**：防冲突白名单正则仅拦截了 `tc-full`，未包含 `tc-tiny` 与 `luci-app-eqos`（`mr3000dciq.config#L176` 已禁用 `luci-app-eqos`），建议补入正则防后续回归。
- **P2（可顺手优化，不阻断 T6）**：
  1. **P2-1 (`packages/mtk-hqos-tier/files/usr/lib/hqos-tier/qdma.sh#L25-L28`)**：极低带宽配置（如 `upload=1, percent=5, min=1`）下 `total * min / 100` 整除为 `0` 时仍设置 `min_en=1`，建议按换算后 `min_rate > 0` 决定 `enabled` 并对 `max_rate` 做 `>= 1` 下限保护。
  2. **P2-2 (`packages/mtk-hqos-tier/files/usr/sbin/hqos-tier-ctl#L48` & `packages/tunnel-hnat-bypass/files/usr/sbin/tunnel-hnat-bypass#L66`)**：`hqos-tier-ctl status` 读取 `qos_toggle` 在上游 `mtk_hnat` 会返回空串（建议改以 `qdma_sch2/3` 为主展示状态）；`tunnel-hnat-bypass` 并发触发（`firewall reload` + `hotplug.d/net`）建议增加 `flock` 串行化。
  3. **P2-3 (`config/mr3000dciq.config#L136-L162` & `packages/luci-app-natpierce/Makefile`)**：未显式勾选 `CONFIG_PACKAGE_luci-i18n-base-zh-cn=y` / `luci-i18n-firewall-zh-cn=y`；`luci-app-natpierce` 若作为独立 `.apk` 后装，建议补充仅清 `/tmp/luci-*` 缓存、不联网下载的 `postinst`。
  4. **P2-4（文档/快照小漂移）**：`README.md#L12` 与 `docs/architecture.md#L62` 仍写 `packages/natpierce-pack`（实际目录为 `packages/luci-app-natpierce`）；`packages/{campus-portal,luci-app-campus-portal}` 缺源仓库 `LICENSE`（重跑 `scripts/sync_campus_portal.sh` 即可对齐）；`AGENTS.md` 存在 CRLF 且缺末尾换行。

## 待验收测试清单（2026-12-30 16:35）

- [x] **T1 - DTS 与分区校验**：验证 `jcg_q30-pro-mtkuboot` 补丁语法、`mediatek,nmbm`、`bmt-max-reserved-blocks = <64>`、`Factory` 只读偏移 `0x180000`、`ubi` 偏移/大小 `0x580000 / 0x6e80000`、`IMAGE_SIZE = 113152k` 及 `SUPPORTED_DEVICES` 覆盖 `jcg,q30`。
- [x] **T2 - 32-bit `fwmark` 位域零冲突审计**：验证 `mtk-hqos-tier`、`tunnel-hnat-bypass` 与 `campus-portal` 所有 nftables 规则均严格保留高字节 `0xff000000` 且互不覆盖低字节 `0x80` / `0x3f`。
- [x] **T3 - 4 级硬件 HQoS 脚本与配置审计**：验证 `qdma_sch2/3`（92% 整形）、`qdma_txq1..4` / `qdma_txq32..35` 参数合法性、shell 语法检查与启停幂等性。
- [x] **T4 - 自定义包 Makefile 与离线二进制打包校验**：验证 `easytier`、`luci-app-natpierce`、`mtk-hqos-tier`、`tunnel-hnat-bypass`、`campus-portal`、`luci-app-campus-portal` 的依赖、无 `sch_cake`/`ifb`/通用 `luci-app-turboacc` 冲突及下载 URL 有效性。
- [x] **T5 - 编译配置与 CI Workflow 校验**：验证 `mr3000dciq.config`、`scripts/build.sh` 与 `.github/workflows/build-mr3000dciq.yml` YAML 合法性、磁盘清理、锁定 Commit 检出及产物收集路径。
- [x] **T6 - 公开仓库 GitHub Actions 云编译实测**：推送公开仓库触发云编译，验证零报错产出 `sysupgrade.bin`、`factory.bin` 及 `.apk`。
