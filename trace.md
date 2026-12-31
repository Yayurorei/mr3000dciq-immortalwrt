# 变更记录 (`trace.md`)

> 按时间降序精炼记录核心里程碑变更（已清理过时中间调试条目）。

- **2026-12-31 18:24**：最终封版前终审根因收口与减负（A1–A8、B2–B4/B6/B7）：同步 `multi-mt7981` 全协议 conntrack 安全代际回收、HNAT 独占锁与纯只读状态、掩码变更安全重装、联合保存不提前退租、轻量状态轮询与热插拔唤醒；新增 `10-tailscale`/`20-easytier` 幂等 `cpwan` 同步钩子消除 Exit Node 配置顺序依赖；`init.d/natpierce`（`r4`）改为 procd 原生托管（删 7 轮 `/proc` 子进程风暴）、核验运行时 `fw4` 链且不吞重载错误；`easytier`（`r3`）新增 `/lib/upgrade/keep.d/easytier` 保留 `/etc/easytier/` 自定义 TOML 并校验 GID 6550/6551；`luci-app-easytier` 实现 `node` 失败短路、非总览页跳过明细及基于 `tunnel_bypass.main.interface` 的精准旁路覆盖检测；实机单读者受控实验证实 `mtk-hqos-tier` L1 硬件队列（PPE QID 1/32）工作正常，保持零过度补丁。
- **2026-12-31 17:34**：全量清理双仓过时文档与中间排错测试记录，保持工作区信息熵可控。
- **2026-12-31 17:05**：[init.d/natpierce](file:///E:/Code/mr3000dciq/packages/luci-app-natpierce/files/etc/init.d/natpierce)（`r3`）新增 OpenWrt 25.12 `firewall4` 专属 `natpierce_zone`（`natpierce <-> lan` + `masq=1`）并改用 `/proc/$p/exe` 精确停服；[99-mr3000dciq-init](file:///E:/Code/mr3000dciq/files/etc/uci-defaults/99-mr3000dciq-init) 补齐保留配置升级后自动恢复 `hqos-tier` 开机自启；实机生效通过。
- **2026-12-31 15:56**：完成发布版云编译 **Run `#52917660603`**（`mr3000dciq-3`），产出 `sysupgrade.bin` / `factory.bin` + 全部 8 个独立 `.apk` 并通过 10/10 SHA256 校验，已刷机验收。
- **2026-12-31 14:37**：发布前全量总审与 8 项收口修复：`luci-app-natpierce` 与 `mr3000dciq.config` 补齐 `iptables-nft` 根治虚拟网卡创建 panic；对齐皎月连（`GID 6550`）与 EasyTier（`GID 6551`）进程组固定出口；`forwarding.lua` 支持 Exit Node 授权隧道区自动入 `@managed_ingress` 与 `^natpierce` 过滤；`collect_artifacts.sh` 收齐全部 8 个自研 APK。
- **2026-12-31 14:18**：同步 `multi-mt7981` 无线 `shadow_wans` P0 修复并通过有线（48.2m）+ 无线（30m）双模实机满载压测（均 0 掉线、L1 队列 0 丢包）。
- **2026-12-31 11:59**：将校园网多拨、Tailscale、EasyTier 三套 LuCI 界面统一为校园网原版高质感视觉样式，全部接入 LuCI 25.12 标准底部「保存并应用 / 保存 / 重置」操作栏，保留零原始 UCI ACL 与 `0600` 密钥隔离。
- **2026-12-31 11:02**：完成原生 25.12 `luci-app-tailscale`、`easytier 2.7.2-2` 与 `luci-app-easytier` 全功能中文化开发（独立 `tailscale_ui`/`easytier_ui` 防火墙区、默认 `tailscale netfilter_mode='off'` 杜绝 `fwmark` 冲突、EasyTier 版本缓存 `0.01s`）。
- **2026-12-31 00:46**：同步 `multi-mt7981` 无线养老级稳定性修复、假在线黑洞自愈与 HNAT/WED 真实流量统计；升级 `mtk-hqos-tier` 至 `1.1.0-1`（白名单、`status-json`、`START=98`、`99-hqos-tier` hotplug）。
- **2026-12-30 19:56**：构建 MR3000D-CIq (512MB) 固件工程基座（`jcg_q30-pro-mtkuboot` NMBM DTS、`010-filogic-hardware-eqos.patch`、`mtk-hqos-tier`、`tunnel-hnat-bypass`、`easytier`、`luci-app-natpierce`、双模 `campus-portal`）并通过首次公开仓库云编译。
