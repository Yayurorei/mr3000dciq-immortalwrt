# 测试项记录与反馈板 (`test.md`)

> 跨智能体共享的独立验收测试记录，按时间降序排列（已清理过时中间调试与旧版失败记录）。

## `natpierce` fw4/PID 修复与 `99-mr3000dciq-init` 升级自启恢复定向审计（2026-12-31 17:04）· PASS

- **结论**：3 个改动文件审计与静态门禁全部 **PASS**（0 阻塞，未修改业务代码）。
- **`natpierce` 与 `Makefile`**：`ensure_fw4_zone`/`cleanup_fw4_zone` 仅维护独立 `natpierce_zone` 与 `natpierce <-> lan` 转发（`input=ACCEPT`、`masq=1`），零触碰 `lan`/`wan`/`cpwan`/`cp_forward`/`fwmark`；`find_natpierce_pids` 按 `/proc/$p/exe == $PROG_BIN` 且排除 `$$` 避免误杀；`exec "$PROG_BIN"` + `group natpierce`(GID 6550) 完好；`Makefile` 含 `PKG_RELEASE:=3`、`+iptables-nft` 及 `./files/etc/init.d/natpierce` 安装。
- **`99-mr3000dciq-init` 与门禁**：`hqos_tier.main.enabled=1` 自动恢复 `/etc/init.d/hqos-tier enable` 位于 `mr3000dciq_initialized` 提前退出之前；2 个脚本 `sh -n` 与 `busybox ash -n` 全过，3 个文件 `0 CRLF`。

## 发布前总审 8 项修复（2 P0 + 3 P1 + 3 P2）极速定向复验（2026-12-31 14:35）· PASS

- **总体结论**：8/8 缺陷修复 + 离线回归与静态门禁全部 **PASS**（未重复测试已通过项，未修改业务代码）。
- **P0 修复（2/2 PASS）**：`luci-app-natpierce/Makefile` 已加 `+iptables-nft` 且 `mr3000dciq.config` 已启 `CONFIG_PACKAGE_iptables-nft=y`（不触碰 `apply_custom.sh` 黑名单）；`init.d/natpierce` 以 `group_add natpierce 6550` + `procd_set_param group natpierce` 运行且 `Makefile`（`PKG_RELEASE:=2`）正确安装，`system.lua` `natpierce.installed` 已含 `/usr/share/natpierce/natpierce`。
- **P1 修复（3/3 PASS）**：`forwarding.lua` `is_tunnel()` 已含 `^natpierce`；`context()` 自动将启用 `dest=='cpwan'` 隧道区在线设备纳入 `c.ingress`/`c.ingress_zone` 且 `fw4()` 按区分别核验不破坏默认 `br-lan` 路径；`init.d/easytier` 以 `group easytier`（GID `6551`）运行，`system.lua` 导出 `easytier.gid=6551`，`copy.js`/`overview-v25.js` 改用 `skgid=6551` + `inbound_udp_port='11010'` 且 `detectPinServiceKey` 兼容新旧规则。
- **P2 修复（3/3 PASS）**：`collect_artifacts.sh` 已收齐全部 8 个自研 APK；`copy.js` 与 `overview-v25.js` Tailscale 端口兜底统一为 `41641`；`config.lua` 无线模式仅在 `old and U.wireless(old)` 时继承 `previous[o.id].mac`。
- **离线回归与门禁（PASS）**：`tests/v2/run.py` Lua 5.1 语法 33/33 与全部 53/53 非基线用例（含新增 `managed_ingress` 断言）全绿；5/5 双仓同步文件 SHA256 字节一致；`bash -n`/`sh -n`/`node --check` 与 10/10 改动文件 `0 CRLF` 全过。

## 双模实机满载压测（有线 48.2m + 无线 30m）与 `shadow_wans` P0 修复复验（2026-12-31 14:18）· PASS

- **`shadow_wans` P0 发现与修复**：有线切无线时若物理 `wan` 仍插未认证校园网网线，主路由表 `default dev wan (metric 0)` 会抢占 `fib daddr oifname` 导致局域网黑洞；已在 `forwarding.lua` / `commit.lua` / `audit.lua` 自动探测非隧道抢占默认口纳入 `@wan_candidates`/`@wan_devices`（不入 `@live`、排除 `@local4`）并纳入拓扑审计，独立 Reviewer 复验双仓一致、0 CRLF 与离线回归 PASS。
- **有线双拨压测（48.2m / 182 采样，Windows `WLAN` `IP_UNICAST_IF` 直连路由器）**：`0` 掉线（`both_off=0/182`）、峰值 `↓90.61M / ↑73.08M`、L1 `0` 丢包、`gen=4`、`audit=ok`、CPU max `0.44`、RAM min `282.8 MB`、温度 `48~61°C`、视频分片 `653/653`。
- **无线双拨压测（30m / 113 采样，插未认证 `wan` 网线直连压测）**：`0` 掉线、`0` 黑洞（`both_off=0/113`）、峰值 `↓91.27M / ↑62.24M`（14.6 GB）、L1 `0` 丢包、`q4_sch0_ticks=0`、`gen=6`、CPU max `0.50`、RAM min `275.5 MB`、温度 `48~61°C`、视频分片 `420/420`。
- **可后续优化项（非阻塞）**：满载下载（4 线程 HTTPS:443）与 1080p 视频（HTTPS:443）同落入 HQoS L2（`q33`），导致下载满载期间出现部分视频重缓冲与延迟抬升（`p95≈138~151ms`），后续可按需在 `mtk-hqos-tier` 对长流大流量（如 `ct bytes > 20M`）自动降级 L3/L4。

## 三 LuCI 应用统一校园网视觉样式与标准底部保存栏独立审计（2026-12-31 11:57）· PASS

- **范围与结论**：仅定向审计三应用前端静态资源变更（后端 `rpcd/ucode`、`acl.d`、`menu.d`、`Makefile`、防火墙/网络模块及 `campus-portal` Lua 后端未改动，直接复用已通过结论）。**总体 PASS（P0: 0，P1: 0，P2: 1）**。
- **静态门禁**：13/13 JS `node --check` 全过、3/3 `style.css` 括号闭合（`184/114/125` 对，零负深度）、16/16 前端文件 `0 CRLF`、零残留 `tailscale.form`/`tailscale.status`/`easytier.sections`/`easytier.status` 引用，核心模块中文注释清晰。
- **`luci-app-campus-portal`**：`components.js` 与 `style.css` 字节级完整还原 `7fcb661`；5/5 前端文件与 `E:\Code\auto_dual_portal\multi-mt7981` SHA256 完全一致；`hqos.js` 与 `overview-v25.js` 保留 `.cp-*` 样式并正确接入底部保存栏（仅改流控跳过 `stage` 与无线重载、联合提交校验拦截与回滚、`cfgO.download_mbps`/`upload_mbps` 优先、`?v=...-hqos3` 缓存破坏）。
- **`luci-app-tailscale`**：9 个 `luci.tailscale` RPC 契约参数名与类型 100% 对齐；`handleSave` 绝不触发 `up`/不发 `auth_key`，`handleSaveApply` 提交前清 `auth_key`/`reset` 并安全渲染 `NeedsLogin` `AuthURL`，`handleReset` 完整还原草稿；5s 轮询不覆写表单；`netfilter_mode='off'` 默认值与非 `off` 警示完好；样式与 Argon 明暗/宽屏对齐 `campus-portal`。
- **`luci-app-easytier`**：40/40 配置字段与 `luci.easytier` 契约零遗漏，`save(payload, true/false)`、`check_toml` 直出后端文案、`uci`/`toml`/`server` 切模式保留草稿、`network_secret`+`keep_secret`、`machine_id` 禁 `-` 开头、`mtu` `1280..1500`、5s 轮询不覆写与样式对齐均通过。
- **P2（已顺手修复并热部署实机验证 PASS）**：`view/tailscale/overview.js` 已补齐 `upRes.auth_url || (fresh && fresh.auth_url) || ''` 回退；`192.168.1.1` 实机部署 16 文件并清理 4 个旧脚本（`tailscale/{form,status}.js`、`easytier/{sections,status}.js`），16/16 静态资源返回 `HTTP 200`，三套应用实时 RPC（双拨 `2/2 healthy`、Tailscale `Running`/`netfilter_mode=off`/`hnat=1`、EasyTier `2.7.2`/`hnat=1`）全部正常。

## 三 LuCI 应用 25.12 规范改造 9 项缺陷定向复验与实机热部署（2026-12-31 11:44）· PASS

- **范围与结论**：仅定向复验 `11:33` 审计检出的 **3 P0 + 2 P1 + 4 P2** 修复与 4 个改动 JS 文件的静态门禁（已通过项直接复用，未重复测试），并热部署至 `192.168.1.1` 联调。**9/9 复验 + 实机验证全部 PASS**。
- **P0/P1 复验**：`easytier/sections.js` `appendToDynamicList` 改为 `widget.setValue(current.concat(added))`（含去重/空输入保护与 `widget.node` 兜底，两快捷按钮反馈正常）；`easytier/overview.js` `saveConfig()` 与 `tailscale/overview.js` `handleSaveApply`/`handleSave` 均改用 `checkDepends() + parse()`，顶部状态栏在提交与失败时绝不被销毁，且 `easytier` 校验失败仅走中文通知不弹英文 `Save error` 框；`easytier/sections.js` `addOption()` 已设 `o.retain = true`，切换 `toml`/`server` 保存不抹除 `uci` 草稿。
- **P2 与门禁复验**：`easytier/sections.js` `syncModel` 已跳过 `.` 前缀内部键、`mtu` 收紧为 `and(uinteger,range(1280,1500))`；`tailscale/overview.js` `cbi-tab-active` 监听已加捕获参数 `true`；`campus-portal/overview-v25.js` 总览容量优先取 `cfgO.download_mbps`/`upload_mbps` 且两仓 SHA256 完全一致（`57EE24F6...`）；4 个改动 JS 文件 `node --check` 全过且 `0 CRLF`。
- **实机联调（`192.168.1.1`）**：热部署 28 文件并清理 3 个旧资源文件、清 LuCI 缓存并重启 `rpcd`；`luci.tailscale`（新增 `save_prefs`、`Running`、`netfilter_mode=off`、`hnat_bypass=1`、7 节点）、`luci.easytier`（5 RPC、`2.7.2` 缓存耗时 `0.01s`、`hnat_bypass=1`）、`campus-portal`（`2/2 healthy`、`hqos_status 100/100M 85%`）全部正常，16/16 静态 JS/CSS 返回 `HTTP 200`。

## 三 LuCI 应用 25.12 原生标准规范改造独立代码审计（2026-12-31 11:33）· FAIL

- **范围与总体结论**：定向审计 `luci-app-tailscale` / `luci-app-easytier` / `luci-app-campus-portal` 改造文件，并对照 OpenWrt `openwrt-25.12` 上游 `form.js`/`ui.js`/`luci.js` 源码逐项核验。静态门禁全绿（13/13 JS `node --check`、6/6 JSON、0 CRLF、CSS 括号闭合、全仓零死引用）。总体 **FAIL**：检出 **P0 阻塞 3 项**、**P1 高优 2 项**、**P2 建议 4 项**（`luci-app-campus-portal` 无 P0/P1，仅 1 项 P2）。
- **P0（阻塞，须修复后再部署）**：
  1. `luci-app-easytier` `easytier/sections.js:199-203`：`appendToDynamicList` 调用 `widget.addItem(val, val, true)` 参数签名错误；25.12 `ui.DynamicList.prototype.addItem(dl, value, text, flash)` 第 1 参数为容器 DOM 节点 `widget.node`，传入字符串必然抛 `TypeError: dl.querySelectorAll is not a function`，导致「添加公共节点模板」与「填入本机局域网网段」两按钮 100% 崩溃（应改为 `widget.setValue(current.concat(added))` 或传入 `widget.node`）。
  2. `luci-app-easytier` `view/easytier/overview.js:80-83,172`：`saveConfig()` 调用 `formCtrl.map.save()`，25.12 `CBIMap.save()` 末尾会执行 `renderContents()` → `dom.content(mapEl, null)` 清空 `mapNode`，而 `saveConfig()` 未重新 `attachLayout()`，导致点击「保存」/「保存并应用」后顶部「运行状态」与启停按钮栏直接消失且 `config_file` 监听丢失（建议改用 `map.checkDepends(); map.parse()` 或将 `summary.el` 置于 `mapNode` 外部）。
  3. `luci-app-tailscale` `view/tailscale/overview.js:116-123,242,290-296,307,352-357`：`handleSaveApply`/`handleSave` 调用 `map.save(null, true)` 同样触发 `dom.content(mapEl, null)` 摘除 `this._statusView.element`，导致 RPC 执行期间状态栏消失，且任意 RPC 失败进入 `catch` 后状态区与警告条永久丢失直至重置/刷新（建议改用 `map.checkDepends(); await map.parse()` 或将 `_statusView.element` 移出 `mapEl`）。
- **P1（高优修复）**：
  1. `luci-app-easytier` `view/easytier/overview.js:172,206`：`formCtrl.map.save()` 未传 `silent=true`，校验失败时会弹出 LuCI 英文 `Save error` 模态框 + 中文通知双层报错（改用 `map.parse()` 可一并根治）。
  2. `luci-app-easytier` `easytier/sections.js:251-540`：按 `mode` 条件隐藏的 `uci`/`toml`/`server` 字段未设 `o.retain = true`，25.12 `parse()` 对未激活字段执行 `remove()` 会删除前端 `mapData.main` 中的全部 UCI 草稿并在 `renderContents()` 后清空表单，切回 `uci` 保存将抹除原有配置。
- **P2（建议优化）**：① `easytier/sections.js:139-145` `syncModel` 删除了 `CBIJSONConfig` 注入的 `.anonymous`/`.name`/`.type`/`.index` 元数据键，应跳过 `.` 开头键；② `view/tailscale/overview.js:82-84` `cbi-tab-active` 监听未传捕获参数 `true`，刷新恢复至日志页签时首帧不立即拉取日志；③ `view/campus-portal/overview-v25.js:1416-1417` `applyStatus` 优先取守护进程旧 `o.download_mbps` 覆盖 `cfgO.download_mbps`，仅改流控出口容量后总览分母未即时刷新；④ `easytier/sections.js:492` `mtu` `datatype` 建议收紧为 `and(uinteger,range(1280,1500))`。
- **核验通过项**：25.12 `CBIMap.reset()` 存在且可用；前后端 RPC 字段/类型 100% 对齐；5s 轮询不覆写表单且离页自动清理；`luci.tailscale` `save_prefs` 不接收 `auth_key`/零原始 UCI ACL/`netfilter_mode='off'` 保留；`luci.easytier` `apply:false` 不重启且保留 `cached_version`/`out.seek(0)`/`rtnl.const.*`/`logs()` 脱敏；`luci-app-campus-portal` 统一底部保存栏、仅改流控免无线重载、联合提交校验拦截与回滚、同步重置及 4 列 `.cp-hotspot`/`prepare_wireless`/`waitForRouter()`/LAN IP 下拉白名单/L1 与 L2–L4 丢包区分全部通过。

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
