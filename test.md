# 测试项记录与反馈板 (`test.md`)

> 跨智能体共享的独立验收测试记录，按时间降序排列。

## 待验收测试清单（2026-12-30 16:35）

- [ ] **T1 - DTS 与分区校验**：验证 `jcg_q30-pro-mtkuboot` 补丁语法、`mediatek,nmbm`、`bmt-max-reserved-blocks = <64>`、`Factory` 只读偏移 `0x180000`、`ubi` 偏移/大小 `0x580000 / 0x6e80000`、`IMAGE_SIZE = 113152k` 及 `SUPPORTED_DEVICES` 覆盖 `jcg,q30`。
- [ ] **T2 - 32-bit `fwmark` 位域零冲突审计**：验证 `mtk-hqos-tier`、`tunnel-hnat-bypass` 与 `campus-portal` 所有 nftables 规则均严格保留高字节 `0xff000000` 且互不覆盖低字节 `0x80` / `0x3f`。
- [ ] **T3 - 4 级硬件 HQoS 脚本与配置审计**：验证 `qdma_sch2/3`（92% 整形）、`qdma_txq1..4` / `qdma_txq32..35` 参数合法性、shell 语法检查与启停幂等性。
- [ ] **T4 - 自定义包 Makefile 与离线二进制打包校验**：验证 `easytier`、`natpierce-pack`、`mtk-hqos-tier`、`tunnel-hnat-bypass`、`campus-portal`、`luci-app-campus-portal` 的依赖、无 `sch_cake`/`ifb`/通用 `luci-app-turboacc` 冲突及下载 URL 有效性。
- [ ] **T5 - 编译配置与 CI Workflow 校验**：验证 `mr3000dciq.config`、`scripts/build.sh` 与 `.github/workflows/build-mr3000dciq.yml` YAML 合法性、磁盘清理、锁定 Commit 检出及产物收集路径。
- [ ] **T6 - 公开仓库 GitHub Actions 云编译实测**：推送公开仓库触发云编译，验证零报错产出 `sysupgrade.bin`、`factory.bin` 及 `.apk`。
