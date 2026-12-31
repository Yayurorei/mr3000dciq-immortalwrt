# 测试项记录与反馈板 (`test.md`)

> 跨智能体共享的独立验收测试记录，按时间降序排列（已清理过时中间调试与旧版失败记录）。

## EasyTier / Tailscale 全功能中文极简 UI 实机联调与 P1 修复验证（2026-12-31 10:56）· PASS

- **P1/P2 修复**：收紧 `easytier/validate.uc` 中 `machine_id` 与 `dev_name` 禁止 `-` 开头，`init.d/easytier` 改为 `--config-server=` / `--machine-id=` / `--rpc-portal=` 等号连写消除 `clap` flag 注入风险；修正 `easytier/overview.js` TOML 校验文案重复与 `luci.easytier` `logs()` 脱敏 `config_server`。
- **MR3000D-CIq（`192.168.1.1`）实机验证**：热部署后抓出并修复 `easytier/network.uc` 中 OpenWrt 25.12 `ucode-mod-rtnl` 常量须通过 `rtnl.const.*` 访问的实机差异；复测 `luci.tailscale`（7 RPC，实测 `Running` / 7 节点 / `local_subnets=["192.168.1.0/24"]` / `wan_zones=["wan","cpwan"]` / `tailscale0` 实时流量 / `logs`）与 `luci.easytier`（5 RPC，`2.7.2` 缓存耗时 `0.01s` / `local_subnets=["192.168.1.0/24"]` / `logs`）全部通过，前端 7 份 JS/CSS 静态资源全返回 `200 OK`。

## EasyTier / Tailscale 全功能极简 UI 与防火墙子网控制独立代码审计（2026-12-31 10:44）· CONDITIONAL PASS

- **范围与总体结论**：全量审计 `easytier` / `luci-app-easytier` / `luci-app-tailscale` 共 28 文件（0 CRLF、4/4 JSON 与 8/8 JS 语法通过、无半成品与死引用）。**P0：0 项**；**P1：1 项**；**P2：4 项**，建议修复 1 项 P1 后合入部署。
- **通过项**：三包 Makefile 均正确安装 `usr/share/ucode/...` 与校验脚本；前后端 `'require'` / `api.js` / `rpcd/ucode` / `acl.d` 100% 对齐；ACL 零原始 UCI 读写；EasyTier `0600` `/var/run/easytier/secret` + `easytier-run` 与停用/切模式清理无回退，保留 `cached_version` / `out.seek(0)` / `>=3000ms` 超时；Tailscale `auth_key` 独占 `0600` 临时文件用完即删且 `logs` 全面脱敏；两套 `firewall.uc` 仅托管带所有权标记的 `easytier_ui` / `tailscale_ui` 及对应转发段，兼容 `wan` + `cpwan`、全关干净清理、零修改 `lan`/`wan`/`cp_zone`/`cp_forward`/`fwmark`/`nftables`/`hqos_tier`/`tunnel_hnat_bypass`；两套前端均实现 3 标签、100% 中文化、5s 静默轮询不覆盖编辑、Argon 宽屏与中文注释。
- **P1（需修复）**：`packages/easytier/files/usr/share/ucode/easytier/validate.uc:107` 允许 `machine_id` 以 `-` 开头，且 `packages/easytier/files/etc/init.d/easytier:162` 以两段分离参数传 `--machine-id "$machine_id"`，存在 `clap` flag 注入或拒启风险；应收紧正则为 `/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/` 并改为 `"--machine-id=$machine_id"`（同步改为 `--config-server=` / `--rpc-portal=`）。
- **P2（建议优化）**：① `packages/easytier/Makefile:42` 以 `$(INSTALL_DATA)`（`0644`）安装 `easytier-validate.uc`（因 `init.d` 显式调用 `/usr/bin/ucode` 可正常运行，无 `fs` 依赖；若需直接执行可加 shebang 并改 `$(INSTALL_BIN)`），两 LuCI 包 `Makefile` 可显式补充 `+ucode-mod-fs +ucode-mod-uci +ucode-mod-ubus`；② `luci-app-easytier` `overview.js:117` 与 `luci.easytier:345` 拼接后文案略重复（“校验失败，校验失败或超时…”）；③ `easytier/firewall.uc` 可补充检测其他 zone 是否已占用同 `dev_name`，`luci.easytier` `logs()` 可补脱敏 `config_server` 令牌；④ `luci-app-tailscale` `diagnostics.js` 可同步展示 `firewall_conflict` 冲突状态。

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
