# 变更记录 (`trace.md`)

> 按时间降序精炼记录关键变更（已清理过时中间排错条目）。

- **2026-12-31 14:37**：完成发布前全量架构总审与全部 8 项缺陷修复（2 P0 + 3 P1 + 3 P2）：为 `luci-app-natpierce` 与 `mr3000dciq.config` 补齐 `iptables-nft`（根治皎月连创建虚拟网卡时调用 `iptables` 缺失 panic）；新增 `natpierce`（GID 6550）与 `easytier`（GID 6551）独立进程组并对齐 `campus-portal` 内穿固定出口 `skgid` 预设与安装检测；`forwarding.lua` 的 `is_tunnel()` 补入 `^natpierce` 并自动将已授权转发至 `cpwan` 的隧道区（如 `tailscale_ui`/`easytier_ui`）在线设备纳入 `@managed_ingress` 以支持 Exit Node；`collect_artifacts.sh` 补齐收集全部 8 个自研 APK；统一 Tailscale 端口兜底 `41641` 并收紧无线 MAC 继承边界。独立 Reviewer 8/8 复验 PASS，用户态热部署实机验证 `natpierce` 已以 `Uid=0, Gid=6550` 运行。

- **2026-12-31 14:18**：同步 `multi-mt7981` 无线模式 `shadow_wans` P0 修复（`forwarding.lua` / `commit.lua` / `audit.lua`），解决有线切无线或无线模式下插着未认证 `wan` 网线时主路由表 metric 0 默认路由导致局域网黑洞的问题；经独立 Reviewer 复验 PASS 并通过实机有线（48.2 分钟）+ 无线（30 分钟）双模满载压测（均 0 掉线、L1 队列 0 丢包）。

- **2026-12-31 11:59**：恢复 `luci-app-campus-portal` 原版高质感视觉样式（`style.css` / `components.js` 还原至 `7fcb661` 并保留「流控」接入标准底部栏与总览容量即时同步），并将 `luci-app-tailscale` 与 `luci-app-easytier` 全面统一为与校园网多拨完全一致的视觉设计体系（同源暗/亮 Argon 配色 Token、圆角卡片头底条、蓝色下划线标签栏、胶囊开关、全宽布局），同时三套应用均保留 LuCI 25.12 标准底部「保存并应用 / 保存 / 重置」操作栏与全部后端安全隔离；经独立 Reviewer 审计（0 P0 / 0 P1，并顺手修复 1 项 `AuthURL` 回退 P2）后热部署至 `192.168.1.1` 实机验证 16/16 静态资源与全部 RPC 正常。

- **2026-12-31 11:44**：将 `luci-app-tailscale`、`luci-app-easytier` 与 `luci-app-campus-portal` 三套 LuCI 界面全面重构为 OpenWrt / ImmortalWrt 25.12 原生标准规范：`tailscale` 与 `easytier` 迁移至 `form.JSONMap` + 原生 `s.tab()`/`cbi-*` 控件并补齐 `luci.tailscale save_prefs` 与 `luci.easytier save(apply=false)` 以接入标准底部「保存并应用 / 保存 / 重置」操作栏（保留密钥隔离与零原始 UCI ACL）；`campus-portal` 统一 `.cbi-map`/`ul.cbi-tabmenu`/`.cbi-section`/`.cbi-value` 并把「流控」收归标准底部栏（仅改流控跳过 `stage` 与无线重载，总览分母优先读取配置容量）；经独立 Reviewer 两轮审计修复 3 P0 + 2 P1 + 4 P2 并复验 9/9 PASS，热部署 `192.168.1.1` 实机验证 16 项静态资源与全部 RPC 正常。

- **2026-12-31 11:02**：根治 Tailscale 默认 `netfilter-mode=on` 创建 `table ip/ip6 mangle` 覆写高 8 位 `fwmark` 触发 `campus-portal` `forwarding_mark_conflict` 的冲突：将 `luci.tailscale` 与 `99-mr3000dciq-init` 默认 `netfilter_mode` 改为 `'off'`，并在 `settings.js` 添加醒目推荐与冲突提示（子网与出口转发交由 `tailscale_ui` 防火墙区域零冲突接管），实机验证双拨与 Tailscale 稳定共存。
- **2026-12-31 10:56**：全面升级 `packages/luci-app-tailscale`、`packages/easytier` 与 `packages/luci-app-easytier` 为开源对标级全功能、100% 地道中文、三标签功能主义极简 UI：补齐自动识别本机 LAN 网段（`192.168.1.0/24`）一键填入、独立所有权 `tailscale_ui` / `easytier_ui` 防火墙子网与出口访问控制（兼容 `wan`+`cpwan`、零触碰 `fwmark` 与 `campus-portal`）、Tailscale 完整子网/出口/标签/SSH/日志参数、EasyTier 三模式（UCI / TOML 校验 / `easytier-web` 远程配置）与 2.7.2 完整 KCP/压缩/SOCKS5/端口转发/日志参数；经独立审计修复 `machine_id` 前导 `-` 与实机 `ucode-mod-rtnl` `rtnl.const.*` 差异后热部署实机全绿通过。
- **2026-12-31 10:08**：新增原生 ImmortalWrt 25.12（`rpcd-mod-ucode` + 组件化 JS）内穿界面 `packages/luci-app-tailscale`（`1.0.0-1`）与 `packages/luci-app-easytier`（`1.0.0-1`），同步增强 `packages/easytier`（`2.7.2-2`：`/usr/libexec/easytier-run` `0600` 密钥文件加载、默认 `easytier0`、子网代理与 `/etc/easytier/*.toml` 防符号链接）；集成进 `mr3000dciq.config`、`apply_custom.sh`、`README.md` 与 `docs/architecture.md`，经独立 Reviewer 18/18 复验通过并热部署实机联调（补齐 EasyTier 版本缓存，轮询耗时 `0.01s`）。
- **2026-12-31 00:46**：同步 `multi-mt7981` HNAT/WED 真实硬件流量统计（流式解析 `/sys/kernel/debug/hnat/all_entry` 逐流增量 + 3s 采样 + `max(sw, hw)`），热部署实机验证总览与单口下载速率恢复真实值。
- **2026-12-31 00:19**：`mtk-hqos-tier` 新增 `etc/hotplug.d/iface/99-hqos-tier` 防止 `ifup` 后 `q4` 脱离 `sch2`；同步 `multi-mt7981` 假在线黑洞自愈、挤下线冷却、`uid` 前缀核对、长期无 DHCP 保守退避与流控 L1/L2-L4 丢包区分优化。
- **2026-12-30 23:55**：同步 `multi-mt7981` 无线双拨 5 P0 + 4 P1 养老级稳定性修复（彻底消除 `ApCliAutoConnect=0` 误关 STA、退租前移、热重启无损接管、界面宽度统一与流控白名单在线 IP 下拉框）。
- **2026-12-30 23:12**：升级 `packages/mtk-hqos-tier` 至 `1.1.0-1`（新增 `bypass_ip` 硬件不限速白名单 `qid 0`、`status-json` 实时队列接口、`START=98` 启动序与默认 `100/100M`）。
- **2026-12-30 19:56**：完成 MR3000D-CIq (512MB) 固件工程基座构建（`jcg_q30-pro-mtkuboot` NMBM DTS、`010-filogic-hardware-eqos.patch`、`mtk-hqos-tier`、`tunnel-hnat-bypass`、`easytier`、离线 `luci-app-natpierce`、双模 `campus-portal`）并通过首次公开仓库云编译（Run `#52733754752`）。
