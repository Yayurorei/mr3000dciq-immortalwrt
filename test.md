# 测试项记录与反馈板 (`test.md`)

> 跨智能体共享的独立验收测试记录，按时间降序排列（已清理过时中间调试与旧版失败记录）。

## Tailscale / EasyTier 独立复验与实机联调（2026-12-31 10:08）· PASS（18/18）

- **ARM64 `rpcd` 隔离安全复验（18/18 PASS）**：两应用 ACL 均去除原始 UCI 读写（只读账号无法窃取密钥、不可绕过 RPC 校验）；EasyTier 密钥经内置 `printf` + `umask 077` 写入 `0600` `/var/run/easytier/secret` 并由 `/usr/libexec/easytier-run` 注入 `ET_NETWORK_SECRET`（`procd/ubus` 参数零暴露）；Tailscale `auth_key` 走 `0600` 临时文件用完即删；TOML 路径限定 `/etc/easytier/*.toml` 逐级拦截符号链接；`/etc/tailscale` 未建时自动以 `0700` 创建；25 文件 0 CRLF。
- **MR3000D-CIq（`192.168.1.1`）实机热部署**：优化 `easytier` 模块级版本缓存（消除冷启动 `1.38s` 超时与轮询 CPU 消耗），实测 `luci.tailscale status` 返回 `1.106.4-2 (OpenWrt)` / `hnat_bypass=true`（`0.05s`），`luci.easytier status` 返回 `2.7.2-2d5d1c9e-20261223` / `hnat_bypass=true`（缓存后 `0.01s`），静态 JS/CSS 全部 `200 OK`，双拨零干扰。

## MR3000D-CIq 6 小时过夜 + 2 小时高强压测（2026-12-31 07:32~09:32）· PASS

- **过夜稳态（01:31~07:26，近 6 小时）**：2.4G/5G 双出口全程 **0 掉线、0 黑洞、0 事件**。
- **2 小时早高峰压测（7203s / 460 采样 / 累计芯片硬转发 73.2 GB / 2.4G `AU + EDCCAEnable=0`）**：
  - 全时段双口同断 **`0/460`（100.00% 持续联网）**；2.4G 黑洞频次由 `6/h` 降至 **`4.5/h`**（9 次/2h），5G 早高峰 4 次黑洞，**13/13 全部自动退租重连并在数秒内回池**。
  - L1 游戏队列 `q1`/`q32`（共 72,100 包）**0 丢包**，上传满载 `p50=37.7ms / p95=70.2ms`（与轻载 `37.0ms` 持平）；`q4_sch0_ticks=0`；Load max `1.10`，可用内存 ≥`282.7 MB`，温度 `48~63°C`。

## MR3000D-CIq 1 小时多场景压测与 HNAT 真实流量实测（2026-12-31 00:46~01:46）· PASS

- **3611s / 231 采样 / 硬件转发 35.7 GB（`↓85M / ↑85M`）**：L1 游戏队列 `0` 丢包，上传满载 `p50=36.6ms`，`q4_sch0_ticks=0`，可用内存 ≥`287.7 MB`，温度 `52~61°C`；5G 全程 `100%` 在线，2.4G 6 次黑洞 6/6 自动救活；`hnat.lua` 实测还原 `status.json` 真实硬件下行速率且零干扰 `qdma_txq*`。

## 固件底层 T1~T6 独立验收与首次云编译基线（2026-12-30 19:55）· PASS

- **T1~T5 离线基线全绿**：`jcg_q30-pro-mtkuboot` 512MB + NMBM（`ubi 0x580000/0x6e80000`，`Factory` 只读）DTS 安全；32-bit `fwmark` 位域零冲突（`hqos_tier` 30/30、`tunnel_hnat_bypass` 32/32、`eqos` 2/2 放行）；4 级硬件 QDMA 与冲突包拦截校验全过。
- **T6 公开仓库云编译（Run `#52733754752`）**：全绿产出 `factory.bin`（37.25 MB）、`sysupgrade.bin`（35.08 MB）及全部原生 `.apk`，本地 `SHA256SUMS` 8/8 通过，`dl/` 与 `toolchain` 缓存落盘。
