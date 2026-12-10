# openwrt-MF833U1

面向 **FriendlyARM NanoPi R2S (`rockchip/armv8`) + ZTE MF833U1 (ZX297520V3)** 的 OpenWrt / ImmortalWrt 一体化控制平台、多通道短信转发服务、**`lpac` eSIM 远程写卡切卡管理** 与定制镜像构建仓库。

> **MF833U1 棒子本体已固化的硬件前提**（无需在 OpenWrt 侧重复配置）：
> - USB 模式：`19d2:0536` 复合模式（`CDC_ECM` 免驱网卡 + 3×AT/诊断串口 + USB ADB），管理 IP `192.168.0.1/24`
> - 第二步虚拟光盘已禁用（`need_support_cdrom_step2=0`），设备名 `ZTE MF833U1 4G`
> - **防限速 `TTL=64` 已固化在棒子内部**，OpenWrt 无需额外写防火墙 TTL 规则
> - 棒子内置轻量助手 `:8088`（`/api/sys`、`/api/ttl`、`/api/cdrom`、`/api/usbname`、`/api/reboot`）
> - AT 串口原生支持 `AT+CSIM` / `AT+CCHO` / `AT+CGLA` / `AT+CCHC`，配合实体 eUICC 卡支持 `lpac` 空中写卡与远程切卡

---

## 核心功能一览

| 模块 | 能力说明 | 路径 / 产物 |
| --- | --- | --- |
| **`mf833u1-sms`** | 零第三方依赖 Python 3 引擎（内置 OpenWrt `python3-light` 缺失 `idna` 编码兜底、无需 `sqlite3`）+ `procd` 守护进程 + USB 热插拔自动绑定 `19d2:0536` 串口与唤醒轮询；支持 **飞书 / Telegram / Bark / 钉钉 / 通用 Webhook** 多通道独立重试、加签、代理、验证码提取、原子 JSON 去重、绕过 R2S 代理直连 `192.168.0.1` | [`package/mf833u1-sms/`](package/mf833u1-sms/)<br>[`mf833u1_ctl.py`](mf833u1_ctl.py) |
| **`luci-app-mf833u1-sms`** | 全新设计的纯 JS 现代 5 页 LuCI 控制台 + `rpcd` 后端（`luci.mf833u1-sms`，兼容 OpenWrt / ImmortalWrt `23.05` / `24.10` / `25.12+`，适配浅色与深色主题）：<br>① **概览与棒子控制**（替代原厂/魔改 `mod.html`）<br>② **短信收发**（搜索高亮 + 验证码一键复制）<br>③ **eSIM 管理**（`lpac` 空中写卡 / 二维码识别 / 切卡刷新基带 / 通知队列）<br>④ **转发设置**（分页全局配置 + 多通道管理与测试）<br>⑤ **运行日志**（独立日志页：级别筛选 / 关键词高亮 / 行数切换 / 自动刷新开关） | [`package/luci-app-mf833u1-sms/`](package/luci-app-mf833u1-sms/) |
| **R2S 镜像与部署脚本** | 官方 ImageBuilder 脚本（Linux 原生 / macOS `--docker`）+ GitHub Actions 云端自动构建 + 现有 R2S 一键脚本（同时兼容 `opkg` 与 OpenWrt 25.x `apk`）+ `--wan` / `--sms-only` 双模式网卡脚本 | [`imagebuilder/`](imagebuilder/)<br>[`.github/workflows/build-r2s-image.yml`](.github/workflows/build-r2s-image.yml)<br>[`scripts/`](scripts/) |

---

## 仓库结构

```text
.
├── .github/workflows/
│   └── build-r2s-image.yml                        # GitHub Actions 自动构建 R2S 定制镜像与双 IPK
├── mf833u1_ctl.py                                 # 零第三方依赖 Python 3 核心引擎与 CLI
├── build-ipk.sh                                   # macOS / Linux 本地双 IPK 构建脚本（无需 SDK）
├── package/
│   ├── mf833u1-sms/                               # 核心包 Makefile、UCI、procd、热插拔（网卡+串口）
│   └── luci-app-mf833u1-sms/                      # LuCI 5 页 JS/CSS 视图、rpcd 后端、ACL、菜单、uci-defaults
├── imagebuilder/
│   ├── build-r2s-image.sh                         # NanoPi R2S ImageBuilder 构建脚本
│   ├── packages.txt                               # 镜像默认预装软件包清单
│   └── files/etc/hotplug.d/net/90-mf833u1-wwan    # 插棒自动配置 wwan4g
├── scripts/
│   ├── install-r2s.sh                             # 现有 R2S 一键部署（兼容 opkg 与 25.12 apk）
│   └── setup-r2s-wan.sh                           # 一键切换 4G WAN (--wan) / 纯短信网关 (--sms-only)
└── R2S_GUIDE.md                                   # NanoPi R2S 完整保姆级接入、扩容与 eSIM 指南
```

---

## LuCI 5 页控制台说明

部署完成后打开 R2S LuCI 后台 → 顶部菜单 **服务 → MF833U1 4G 控制台**：

1. **概览与棒子控制 (`overview`)**
   - 顶部实时在线状态、运营商/频段徽章、服务状态与一键「重启服务 / 停止 / 立即查短信 / 一键测试推送」；
   - **4 格 KPI 卡片**：4G 信号格 + RSRP 质量徽章 + RSRQ/SINR、WAN IP/APN/流量、**防限速 TTL (`64/65/128/关闭`) 实时切换**、**R2S 接口模式 (`4G WAN` / `纯短信防偷跑`) 一键切换**；
   - **完整硬件控制**：网络制式 (`自动 / 仅 4G / 仅 3G`)、数据漫游开关、第二步虚拟光盘隐藏/恢复、USB 设备名称修改、棒子软重启、IMEI/ICCID/PCI/Cell ID/棒子内存与运行时间。
2. **短信收发 (`sms`)**
   - 关键词搜索高亮、全部/机身 NV/SIM 分段筛选、`仅收件箱` 过滤（自动屏蔽发件箱与发送失败记录 `tag 2/3/4`）；
   - 弹窗式写短信（中文 Unicode、字数/分段统计、常用查话费/查流量快捷指令）；
   - 卡片化短信展示：**大号一键复制验证码胶囊**、已推送通道绿色徽章、带确认框的删信操作。
3. **eSIM 管理 (`esim`)**
   - 面向插在 MF833U1 **Micro-SIM 卡槽**中的实体可写 eSIM 卡（支持 **520eSIM U3/U1、9eSIM、ESTKme** 等标准 GSMA SGP.22 / `EasyEUICC` / `Nekoko` 兼容卡）；
   - 自动检测 R2S 上的 `lpac` 与 `/dev/ttyUSB0`（支持切换 AT 串口、自定义 ISD-R AID、SM-DP+ 下载代理、切卡后自动刷新基带开关）；
   - **芯片信息**：读取 EID（一键复制）、剩余 NVRAM 空间、已装应用数与默认 SM-DP+；
   - **空中写卡**：粘贴 `LPA:1$SM-DP+$MatchingID` 自动解析，或直接拖拽/粘贴/上传二维码图片识别写入，支持填写 Confirmation Code 与自定义 IMEI；
   - **Profile 与通知管理**：一键启用切卡并自动执行 `AT+CFUN=0/1` 刷新基带、停用、改备注名、删除，以及运营商通知队列一键全部上报清理；内置串口独占锁防止并发冲突。
4. **转发设置 (`settings`)**
   - 原生 LuCI `form.Map` + UCI 持久化，全局设置拆分为「基础设置 / 过滤与存储」分页；支持配置 **HTTP 推送出口线路**（默认路由 / 仅宽带 WAN / 强制走 4G 流量卡 `wwan4g` / 宽带优先断网切 4G 兜底，内置策略路由与 4G DNS 解析，即使在「仅短信防偷跑」模式下也能精准控制推送出口）；
   - 推送通道网格支持多开 **飞书（HMAC 加签）/ Telegram（Bot Token + 反代/代理）/ Bark（iOS 验证码自动复制 + timeSensitive）/ 钉钉（SEC 加签）/ 通用 Webhook / 短信转发到手机号（无网无流量直发 + 防循环保护）**，支持单通道独立覆写出口线路，带单通道与全通道测试。
5. **运行日志 (`logs`)**
   - 独立大屏深色等宽实时日志终端（`logread -e mf833u1-sms`），支持按级别筛选（全部 / 错误 / 警告 / 成功）、关键词搜索高亮、行数切换（`80 / 200 / 500`）、5 秒自动刷新开关、一键复制当前过滤结果与滚动到底部。

---

## 快速安装

### 方式 1：ImmortalWrt 25.12+ (`apk`) 或现有 R2S 一键脚本部署（推荐）

如使用官方 **Firmware Selector** 定制 R2S 刷机镜像，建议在 `Installed Packages` 末尾追加：

```text
kmod-usb-net-cdc-ether usb-modeswitch kmod-usb-serial-option python3-light python3-urllib python3-openssl curl usbutils lpac
```

刷机上线后，从本地传仓库到 R2S 一键安装：

```bash
git clone git@github.com:CERNss/openwrt-MF833U1.git
scp -r openwrt-MF833U1 root@<R2S_IP>:/tmp/openwrt-MF833U1
ssh root@<R2S_IP> "sh /tmp/openwrt-MF833U1/scripts/install-r2s.sh"
```

### 方式 2：OpenWrt / ImmortalWrt 23.05 / 24.10 (`opkg`) 安装双 `.ipk`

```bash
bash build-ipk.sh
scp dist/mf833u1-sms_*.ipk dist/luci-app-mf833u1-sms_*.ipk root@<R2S_IP>:/tmp/
ssh root@<R2S_IP> '
  opkg update
  opkg install kmod-usb-net-cdc-ether kmod-usb-serial-option python3-light python3-urllib python3-openssl ca-bundle curl lpac
  opkg install /tmp/mf833u1-sms_*.ipk /tmp/luci-app-mf833u1-sms_*.ipk
'
```

### 方式 3：GitHub Actions / ImageBuilder 定制 R2S 刷机镜像

- **云端**：在 GitHub 仓库进入 **Actions → Build NanoPi R2S MF833U1 Custom Image → Run workflow**，选择版本、`modem_mode`（`wan` / `sms-only`）与 `lan_ip`（避免 `192.168.0.x`）。
- **本地（macOS 加 `--docker`）**：
  ```bash
  bash imagebuilder/build-r2s-image.sh --docker --distro immortalwrt --version 24.10.1 --modem-mode wan --lan-ip 192.168.23.1
  ```

---

## 配置网卡接口与常用命令

```sh
# 4G 上网（metric=20 备份/主 WAN）+ 短信转发
sh /tmp/openwrt-MF833U1/scripts/setup-r2s-wan.sh --wan

# 纯短信转发网关（defaultroute=0, peerdns=0，绝不走 4G 流量）
sh /tmp/openwrt-MF833U1/scripts/setup-r2s-wan.sh --sms-only

# 常用 CLI
mf833u1-sms status                      # 棒子射频/SIM/TTL JSON 状态
mf833u1-sms sms list --inbox-only       # 仅查看收件箱短信
mf833u1-sms sms send 10086 "CXLL"       # 发送短信
mf833u1-sms test                        # 向所有已启用通道发送模拟验证码测试
/etc/init.d/mf833u1-sms poll_now        # 立即唤醒守护进程查新短信
logread -f -e mf833u1-sms               # 实时查看日志
```

---

## SIM / eSIM 卡兼容性实测结论

| 卡类型 | 4G 上网 | 短信收发/转发 | 说明 |
| --- | :---: | :---: | --- |
| **中国移动 / 中国联通 实体卡** | ✅ | ✅ | 完美支持 |
| **中国电信 实体卡** | ✅ | ❌ | MF833U1 无 VoLTE/IMS，已退 2G/3G 地区电信卡无法收发短信 |
| **支持国内 4G 漫游的海外 SIM / eSIM** | ✅ | ✅ | 如香港 ClubSIM / 3HK、部分英美 4G 漫游保号卡 |
| **仅走国内 2G 漫游回落的海外卡** | ❌ | ❌ | 国内版 MF833U1 无 2G GSM（如马来西亚 Hotlink 无法驻网） |

- **棒子本体零刷机 Root 解锁、机内魔改源码与 AT 指令手册**：已独立维护在 **[CERNss/MF833U1](https://github.com/CERNss/MF833U1)**（详见 [`MODEM_ROOT_GUIDE.md`](https://github.com/CERNss/MF833U1/blob/main/MODEM_ROOT_GUIDE.md)）。
- **NanoPi R2S 部署、SD 卡全容量扩容（含 RK3328 引导区防踩坑）、eSIM 写卡与四平台 Webhook 指南**：请查阅 **[`R2S_GUIDE.md`](R2S_GUIDE.md)**。
