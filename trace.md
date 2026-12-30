# 变更记录 (`trace.md`)

> 按时间降序精炼记录每次变更。

- **2026-12-30 19:56**：T6 公开仓库 GitHub Actions 云编译（Run `#52733754752`）全绿 PASS，本地下载至 `artifacts/` 完成 8/8 `SHA256SUMS` 与镜像结构校验，工具链与下载缓存均已落盘。
- **2026-12-30 18:46**：修复 T6 首次云编译中 `luci-app-natpierce` 的 `Build/Prepare` 二次 `$(eval)` 展开 `$$` 导致的打包失败（改用零 `$` 的 `find -exec cp`）；增强 `scripts/build.sh`（启用 `BUILD_LOG=1` 与失败自动 `-j1 V=s` 输出）与 CI 流水线（非取消时强制保存 `dl/` 与 `toolchain` 缓存），准备触发第二次云编译。
- **2026-12-30 17:33**：完成 MR3000D-CIq (512MB) 固件工程构建（`jcg_q30-pro-mtkuboot` NMBM DTS/镜像、`010-filogic-hardware-eqos.patch`、`mtk-hqos-tier` 4 级硬件流控、`tunnel-hnat-bypass` 内穿 HNAT 旁路、`easytier` 与离线 `luci-app-natpierce`、同步双模无 CAKE `multi-mt7981` 校园网插件及 GitHub Actions 云编译流水线），独立 Reviewer T1~T5 及全部 4 P1 + 4 P2 复验全绿 PASS。
- **2026-12-30 16:35**：初始化 `E:\Code\mr3000dciq` 固件工程 Git 仓库与核心架构文档（`README.md`、`docs/architecture.md`、`wise.md`、`trace.md`、`test.md`），锁定上游基座 `chasey-dev/immortalwrt-mt798x-rebase@907179cbd514dc1eb4e23b9f31908fe651c57e62` 与 `jcg_q30-pro-mtkuboot` NMBM 分区契约。
