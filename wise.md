# 工程智慧与原理共识板 (`wise.md`)

> 固化已验证可行的底层共识与避坑经验，跨智能体共享。

## 1. MR3000D-CIq (512MB) 硬件与 NMBM 实测共识
- **设备映射**：MT7981B 版 MR3000D-CIq 对应 `jcg_q30-pro`，实机 `board_name = jcg,q30`，可用内存 `491568 KiB`（512MB 真版）。
- **NMBM 物理实锤**：U-Boot (`mtd4` FIP) 含 `Initializing NMBM`，闪存最后一块 `0x07fe0000` 刻有魔数 `"NMM0"`（`0x304d4d4e`），`mgmt_start_pb = 960`（尾部保留 `64 blocks = 8 MiB`）。
- **安全分区红线**：绝不刷无 NMBM 的 `.itb`；必须使用 `jcg_q30-pro-mtkuboot`，开启 `mediatek,nmbm`、`bmt-max-reserved-blocks = <64>`，`ubi` 对齐 `0x580000 / 0x6e80000`（距 NMBM 管理区保留 4 MiB 缓冲），`Factory` (`0x180000`, 2MB) 严格 `read-only`。

## 2. 无线驱动、射频与上游基座共识
- **基座锁版**：锁定 `chasey-dev/immortalwrt-mt798x-rebase@907179cbd514dc1eb4e23b9f31908fe651c57e62`（ImmortalWrt 25.12 / Linux 6.12 LTS / 原生 APK / `mt_wifi 7.6.7.3` + `20261117` MT7981 固件 + SAEnguine 修复 + 下行 HQoS 排除 WAN 口修复），不盲追滚动 HEAD。
- **2.4G 射频实测**：`Factory` EEPROM 硬件上限为 `23.5 dBm`（`TxPower=100, SKUenable=0` 已达上限）；宿舍 2.4G 信道 6 高干扰下默认 `EDCCAEnable=1`（`-66 dBm` 退避）会诱发高 TX 丢包，切 `CountryCode=AU` + `EDCCAEnable=0` 可将 2.4G 黑洞率降低 ~25%；但路由器紧贴校园网 AP（信号达 `-7 dBm`）会触发近场接收削波（CRC 错包 ~80%）导致拿不到 DHCP，应保持 1–2m 距离（`-35 ~ -50 dBm`）。
- **皎月连 OpenWrt 25.12 适配**：官方 `natpierce` 二进制内部硬调 `iptables`（必须内置 `iptables-nft`），且 `table ip filter` 的 `ACCEPT` 不能绕过 `table inet fw4`，需通过 `init.d/natpierce` 维护独立 `fw4` `natpierce_zone`（`natpierce <-> lan` + `masq=1`）并以 `GID 6550` 运行对齐多拨 `skgid` 固定出口（EasyTier 对应 `GID 6551`）。

## 3. 全硬件转发 + HQoS + 双模校园网零冲突原理
- **32-bit `fwmark` 位域**：`0xff000000` 归 `campus-portal`，`0x00ff0000` 归 Tailscale/服务，`0x00000080` 归 HNAT 旁路位，`0x0000003f` 归 MTK 64-QDMA 硬件队列 QID。外部规则修改 `mark` 必须按位掩码读写，严禁覆盖高位。
- **Tailscale 必须关闭内置 `netfilter-mode=off`**：Tailscale `1.106.x` 在 `netfilter-mode=on` + `fw_mode=nftables` 下会自动创建 `table ip/ip6 mangle` 并写入 `meta mark set ct mark & 0x00ff0000` / `ct mark set meta mark & 0x00ff0000`，会清零高 8 位并触发 `campus-portal` 的 `forwarding_mark_conflict` 断网保护。本固件默认 `netfilter_mode='off'`，由 `luci-app-tailscale` 维护的独立 OpenWrt `firewall4` `tailscale_ui` 区域安全接管子网转发与地址伪装（零 `fwmark` 冲突）。
- **严禁混开 `firewall4` Flow Offloading 与 `mtk_hnat`**：共用 PPE 硬件会引发断流或 panic。
- **QDMA 计数器与真实吞吐读取**：`/sys/kernel/debug/hnat/qdma_txq*` 为**读后清零**（仅由 `hqos-tier-ctl status-json` 消费）；守护进程实时流量统计必须改读累计只读的 `/sys/kernel/debug/hnat/all_entry` 并逐流求增量，收发分别取 `max(sw, hw)` 防止上行双计。
- **HQoS 上行调优**：`qdma_sch2/3` 总整形上限必须**低于**实测出口真实瓶颈（如无线双拨 ~90M 上行时设 `100M × 85% = 85M`），否则排队会溢出到上游 AP 引起游戏缓冲膨胀；另需 `99-hqos-tier` hotplug 防止 `ifup` 后内核把 `q4` 重置回 `sch0`。

## 4. 安全打包与 OpenWrt 25.12 避坑共识
- **敏感密钥零泄露**：`procd_set_param env` 会将值写进 `ubus` 注册 JSON 命令行参数，敏感密钥（如 `ET_NETWORK_SECRET`）必须用 shell 内置 `printf` + `umask 077` 写入 `0600` 临时文件并由专用包装脚本加载后 `exec`；LuCI 应用 ACL 不授予含密钥 UCI 包的原始读写权限，全部经由校验完备的 `rpcd-mod-ucode` 入口访问。
- **ARM64 静态二进制冷启动缓存**：官方 `easytier-core --version` 在 MT7981B 上冷启动耗时 ~1.38s，RPC 状态接口应缓存版本号并保留 ≥3s 子进程超时。
- **OpenWrt 25.12 `ucode-mod-rtnl` 导出规范**：`rtnl` 模块的常量（`RTM_GETADDR`、`NLM_F_DUMP`、`AF_INET` 等）挂在 `rtnl.const` 下而非顶层导出，必须用 `import * as rtnl from 'rtnl'; rtnl.const.RTM_GETADDR` 访问。
- **OpenWrt `Build/Prepare` 二次展开红线**：`Build/Prepare` 经 `$(eval)` 二次展开，recipe 内避免 `$$var`，改用无 `$` 的 `find ... -exec cp {} ... \;`；CI 缓存保存须加 `!cancelled()`。
