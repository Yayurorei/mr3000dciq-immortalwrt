# 变更记录 (`trace.md`)

> 按时间降序精炼记录每次变更。

- **2026-12-31 00:46**：同步 `multi-mt7981` HNAT/WED 硬件转发真实流量统计（流式解析 `/sys/kernel/debug/hnat/all_entry` 逐流增量 + 3 秒采样 + `max(sw, hw)`），热部署至 MR3000D-CIq 实机验证总览聚合及单出口下行速率恢复真实硬件值。
- **2026-12-31 00:19**：`mtk-hqos-tier` 新增 `etc/hotplug.d/iface/99-hqos-tier` 防止 `ifup` 后 `q4` 脱离 `sch2`；同步 `multi-mt7981` 假在线黑洞自愈、挤下线防抢登冷却、`uid` 前缀核对、长期无 DHCP 保守退避与流控 L1/L2-L4 丢包区分优化，热部署至 MR3000D-CIq 准备启动 1 小时压力测试。
- **2026-12-30 23:55**：同步 `multi-mt7981` 无线双拨 5 P0 + 4 P1 养老级稳定性修复副本至 `packages/{campus-portal,luci-app-campus-portal}`，MR3000D-CIq 实机无损重启、18 秒 92 Mbps 双路满载+并发扫描压测、流控白名单实测全绿通过。
- **2026-12-30 23:25**：同步 `multi-mt7981` 界面与流控体验优化（统一 5 个标签页宽度、流控页改名并统一承载出口上下行容量设置、不限速白名单升级为局域网在线 IP 下拉框），已热部署至 MR3000D-CIq 实机验证通过。
- **2026-12-30 23:12**：升级 `packages/mtk-hqos-tier` 至 `1.1.0-1`（新增 `bypass_ip` 硬件不限速白名单走 `qid 0`、新增 `hqos-tier-ctl status-json` 实时队列统计接口、调整 `START=98` 监听 `eqos` 并开启 QoS 后重写 `q4` 防止归位偏移、默认带宽改为 `100/100`）；同步 `multi-mt7981` 无线热修与融合 HQoS 界面副本至 `packages/{campus-portal,luci-app-campus-portal}`，已热部署至 MR3000D-CIq 实机烟雾验收通过。
- **2026-12-30 19:56**：T6 公开仓库 GitHub Actions 云编译（Run `#52733754752`）全绿 PASS，本地下载至 `artifacts/` 完成 8/8 `SHA256SUMS` 与镜像结构校验，工具链与下载缓存均已落盘。
- **2026-12-30 18:46**：修复 T6 首次云编译中 `luci-app-natpierce` 的 `Build/Prepare` 二次 `$(eval)` 展开 `$$` 导致的打包失败（改用零 `$` 的 `find -exec cp`）；增强 `scripts/build.sh`（启用 `BUILD_LOG=1` 与失败自动 `-j1 V=s` 输出）与 CI 流水线（非取消时强制保存 `dl/` 与 `toolchain` 缓存），准备触发第二次云编译。
- **2026-12-30 17:33**：完成 MR3000D-CIq (512MB) 固件工程构建（`jcg_q30-pro-mtkuboot` NMBM DTS/镜像、`010-filogic-hardware-eqos.patch`、`mtk-hqos-tier` 4 级硬件流控、`tunnel-hnat-bypass` 内穿 HNAT 旁路、`easytier` 与离线 `luci-app-natpierce`、同步双模无 CAKE `multi-mt7981` 校园网插件及 GitHub Actions 云编译流水线），独立 Reviewer T1~T5 及全部 4 P1 + 4 P2 复验全绿 PASS。
- **2026-12-30 16:35**：初始化 `E:\Code\mr3000dciq` 固件工程 Git 仓库与核心架构文档（`README.md`、`docs/architecture.md`、`wise.md`、`trace.md`、`test.md`），锁定上游基座 `chasey-dev/immortalwrt-mt798x-rebase@907179cbd514dc1eb4e23b9f31908fe651c57e62` 与 `jcg_q30-pro-mtkuboot` NMBM 分区契约。
