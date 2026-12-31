# 测试项记录与反馈板 (`test.md`)

> 跨智能体共享的独立验收测试基线，按时间降序排列（已清理已覆盖的中间失败与历史迭代记录）。

## 2026-12-31 18:24 · 终审全量根因修复（A1–A8、B2–B4/B6/B7）独立验收与 6 项实机边界核验 · PASS

- **独立 Codex Reviewer 验收**：`tests/v2/run.py` 全量 `ALL PASS 59`（Lua 5.1 语法 33/33）；真机 ARM64 `ucode` 编译 5/5 脚本模块全过；BusyBox `ash -n`、JS、双仓字节一致性与 0 CRLF 全过；禁止区域（`mtk-hqos-tier`、`tunnel-hnat-bypass`、`acl.d`、`config/`、`patches/`）零改动。
- **实机受控硬件队列实验（A8）**：单读者固定五元组 UDP:123 流（80 包）实证 `all_entry` 硬件绑定 `PPE QID 1`（上行 L1、`info2=0xf89101`）与 `QID 32`（下行 L1、`info2=0x4fa9120`），单读者 QDMA 统计 `q1=+96 / q32=+57` 且 0 丢包，证实 `mtk-hqos-tier` 数据面完全有效。
- **6 项实机边界核验（`192.168.1.1`）**：① 并发 HNAT 清表期间 `restore_pending()` 即刻让锁、`status()` 纯只读、`hook_toggle` 恢复 `enabled`；② 皎月连 procd 重启耗时 `0.40s`、`Uid=0/Gid=6550`、`fw4 forward_natpierce` 链存在；③ `10-tailscale` / `20-easytier` 同步钩子退出码 `0`；④ `sysupgrade -l` 实证包含 `/etc/config/easytier` 与 `/etc/easytier/*`；⑤ `luci.easytier status {"detail":false}` 与 `luci.tailscale status` 正常返回 `hnat_bypass_covered=true`；⑥ 校园网无线双出口 `2/2` 在线、`pin_ts`/`pin_np` 激活、`audit=ok`、`hqos-tier` `EN=1 (85M)`、`rpcd` 稳定在 `9 FD / 4.2 MB RSS`。

## 2026-12-31 17:04 · 皎月连 `fw4` 专属放行与 `hqos-tier` 升级自启复验 · PASS

- **静态与逻辑复验**：[init.d/natpierce](file:///E:/Code/mr3000dciq/packages/luci-app-natpierce/files/etc/init.d/natpierce)（`ensure_fw4_zone`/`cleanup_fw4_zone` 仅维护 `natpierce <-> lan`、`readlink /proc/$p/exe` 防自杀、`GID 6550`）、[Makefile](file:///E:/Code/mr3000dciq/packages/luci-app-natpierce/Makefile)（`r3` + `+iptables-nft`）与 [99-mr3000dciq-init](file:///E:/Code/mr3000dciq/files/etc/uci-defaults/99-mr3000dciq-init) 经 `sh -n`/`busybox ash -n` 与 0 CRLF 全过。
- **实机验证（`192.168.1.1`）**：`natpierce` 以 `Uid=0, Gid=6550` 运行，`fw4` 加载 `natpierce ↔ lan` 与 `fullcone` NAT，`pin_np='active'`、`audit='ok'`、`hqos=1`（`EN=1, 85 Mbps`）全部正常。

## 2026-12-31 15:56 · 发布版云编译 Run `#52917660603`（`mr3000dciq-3`）与刷机验收 · PASS

- **云编译与校验**：1h14m50s 成功构建 `jcg_q30-pro-mtkuboot-squashfs-{sysupgrade,factory}.bin` 及全部 8 个独立 `.apk`，`SHA256SUMS` `10/10 OK`。
- **实机刷机验收**：保留配置升级后确认内置 `iptables v1.8.10 (nf_tables)`、`luci-app-tailscale`/`luci-app-easytier`/`luci-app-campus-portal` 核心文件与本地仓库 SHA256 100% 一致，皎月连成功创建 `natpierce`（`10.6.22.1/24`）无崩溃。

## 2026-12-31 14:37 · 发布前全量总审与 8 项修复复验 · PASS

- **总审与复验**：自动检测/恢复状态机、双模独立性、三套内穿安全与位域隔离全过；8/8 修复项（`iptables-nft`、皎月连/EasyTier GID 6550/6551、Exit Node `@managed_ingress`、`^natpierce` 过滤、8 APK 收集、Tailscale `41641`、无线 MAC 继承边界）复验全绿，`tests/v2/run.py` 非基线用例 `53/53 PASS`，双仓同步 0 字节差异。

## 2026-12-31 14:18 · 双模实机满载压测（有线 48.2m + 无线 30m）· PASS

- **有线双拨（48.2m / 182 采样）**：`0` 掉线（`both_off=0/182`）、峰值 `↓90.61M / ↑73.08M`、L1 `0` 丢包、`gen=4`、`audit=ok`、Load Average ≤`0.44`、内存 ≥`282.8 MB`、温度 `48~61°C`、视频分片 `653/653`。
- **无线双拨（30m / 113 采样，插未认证 `wan` 网线直连压测）**：`0` 掉线、`0` 黑洞（`both_off=0/113`）、峰值 `↓91.27M / ↑62.24M`（14.6 GB）、L1 `0` 丢包、`q4_sch0_ticks=0`、`gen=6`、Load Average ≤`0.50`、内存 ≥`275.5 MB`、温度 `48~61°C`、视频分片 `420/420`。

## 2026-12-31 11:59 · 三套 LuCI 应用统一校园网视觉样式与标准底部保存栏 · PASS

- **独立审计与实机验证**：13/13 JS 语法、3/3 CSS 括号闭合、0 CRLF、全部 RPC 契约（Tailscale 9 方法 / EasyTier 40 字段 / 校园网流控免无线重载）及安全红线（零原始 UCI ACL、`0600` 密钥隔离、`netfilter_mode='off'`）全绿；`192.168.1.1` 16/16 静态资源 `HTTP 200`。

## 2026-12-30 19:56 · 固件底层安全基线（T1–T5）· PASS

- **分区与 DTS**：512 MiB 内存、NMBM `ratio=1 / reserved=64`、`ubi 0x580000 / 0x6e80000`（距 NMBM 管理区保留 4 MiB）、`Factory` 只读零破坏。
- **32-bit `fwmark` 与包定义**：WSL2 内核实载 `nft` 审计零冲突（`hqos_tier 30/30`、`tunnel_hnat_bypass 32/32`、`eqos 2/2`），无 CAKE/IFB/tc/冲突加速器残留。
