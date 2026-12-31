# 变更记录 (`trace.md`)

> 按时间降序精炼记录关键变更（已清理过时中间排错条目）。

- **2026-12-31 10:08**：新增原生 ImmortalWrt 25.12（`rpcd-mod-ucode` + 组件化 JS）内穿界面 `packages/luci-app-tailscale`（`1.0.0-1`）与 `packages/luci-app-easytier`（`1.0.0-1`），同步增强 `packages/easytier`（`2.7.2-2`：`/usr/libexec/easytier-run` `0600` 密钥文件加载、默认 `easytier0`、子网代理与 `/etc/easytier/*.toml` 防符号链接）；集成进 `mr3000dciq.config`、`apply_custom.sh`、`README.md` 与 `docs/architecture.md`，经独立 Reviewer 18/18 复验通过并热部署实机联调（补齐 EasyTier 版本缓存，轮询耗时 `0.01s`）。
- **2026-12-31 00:46**：同步 `multi-mt7981` HNAT/WED 真实硬件流量统计（流式解析 `/sys/kernel/debug/hnat/all_entry` 逐流增量 + 3s 采样 + `max(sw, hw)`），热部署实机验证总览与单口下载速率恢复真实值。
- **2026-12-31 00:19**：`mtk-hqos-tier` 新增 `etc/hotplug.d/iface/99-hqos-tier` 防止 `ifup` 后 `q4` 脱离 `sch2`；同步 `multi-mt7981` 假在线黑洞自愈、挤下线冷却、`uid` 前缀核对、长期无 DHCP 保守退避与流控 L1/L2-L4 丢包区分优化。
- **2026-12-30 23:55**：同步 `multi-mt7981` 无线双拨 5 P0 + 4 P1 养老级稳定性修复（彻底消除 `ApCliAutoConnect=0` 误关 STA、退租前移、热重启无损接管、界面宽度统一与流控白名单在线 IP 下拉框）。
- **2026-12-30 23:12**：升级 `packages/mtk-hqos-tier` 至 `1.1.0-1`（新增 `bypass_ip` 硬件不限速白名单 `qid 0`、`status-json` 实时队列接口、`START=98` 启动序与默认 `100/100M`）。
- **2026-12-30 19:56**：完成 MR3000D-CIq (512MB) 固件工程基座构建（`jcg_q30-pro-mtkuboot` NMBM DTS、`010-filogic-hardware-eqos.patch`、`mtk-hqos-tier`、`tunnel-hnat-bypass`、`easytier`、离线 `luci-app-natpierce`、双模 `campus-portal`）并通过首次公开仓库云编译（Run `#52733754752`）。
