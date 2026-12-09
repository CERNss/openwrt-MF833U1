# r2s-MF833U1

面向 **FriendlyARM NanoPi R2S (`rockchip/armv8`) + ZTE MF833U1 (ZX297520V3)** 的 OpenWrt / ImmortalWrt 定制镜像、CLI 守护服务与 LuCI 网页插件仓库。

> **棒子本体已固化的前提**（无需在 OpenWrt 侧重复配置）：
> - USB 模式已固化为 `19d2:0536`（`CDC_ECM` 免驱网卡 + 3×AT 串口 + USB ADB），管理 IP `192.168.0.1/24`
> - 第二步虚拟光盘已禁用（`need_support_cdrom_step2=0`），设备名 `ZTE MF833U1 4G`
> - **防限速 `TTL=64` 已固化在棒子内部**，R2S 无需额外写防火墙 TTL 规则
> - 棒子内置轻量助手 `:8088`（`/api/sys`、`/api/ttl` 等）与魔改控制台 `http://192.168.0.1/mod.html`

---

## 组件一览

| 组件 | 说明 | 产物 / 路径 |
| --- | --- | --- |
| **`mf833u1-sms`** | 零第三方依赖 Python 3 引擎 + `procd` 守护进程 + USB 热插拔唤醒；支持飞书 / Telegram / Bark / 钉钉 / 通用 Webhook 多通道独立重试、加签、代理、验证码提取、原子 JSON 去重、绕过 R2S 代理直连 `192.168.0.1` | [`dist/mf833u1-sms_1.0.0-1_all.ipk`](dist/mf833u1-sms_1.0.0-1_all.ipk)<br>[`package/mf833u1-sms/`](package/mf833u1-sms/) |
| **`luci-app-mf833u1-sms`** | 纯 JS 现代 LuCI 插件 + `rpcd` 后端（`luci.mf833u1-sms`，零 Lua 依赖，兼容 OpenWrt / ImmortalWrt 21.02~24.10+）；支持实时信号 / RSRP / TTL / 日志查看、可视化配置多通道、一键测试推送与短信收发/删信 | [`dist/luci-app-mf833u1-sms_1.0.0-1_all.ipk`](dist/luci-app-mf833u1-sms_1.0.0-1_all.ipk)<br>[`package/luci-app-mf833u1-sms/`](package/luci-app-mf833u1-sms/) |
| **NanoPi R2S 定制镜像** | 官方 ImageBuilder 一键构建脚本（支持原生 Linux x86_64 与 macOS `--docker`）+ GitHub Actions 云端自动构建；预装 `kmod-usb-net-cdc-ether`、Python 3 最小集、中文 LuCI、双插件与插棒自动配置 `wwan4g` 热插拔 | [`imagebuilder/build-r2s-image.sh`](imagebuilder/build-r2s-image.sh)<br>[`.github/workflows/build-r2s-image.yml`](.github/workflows/build-r2s-image.yml) |

---

## 仓库结构

```text
.
├── .github/workflows/
│   └── build-r2s-image.yml                # GitHub Actions 自动构建 R2S 定制镜像与双 IPK
├── mf833u1_ctl.py                         # 零第三方依赖 Python 3 核心引擎
├── build-ipk.sh                           # macOS / Linux 跨平台双 IPK 打包脚本（无需 SDK）
├── dist/
│   ├── mf833u1-sms_1.0.0-1_all.ipk        # 核心服务包
│   └── luci-app-mf833u1-sms_1.0.0-1_all.ipk # LuCI 网页插件包
├── package/
│   ├── mf833u1-sms/                       # OpenWrt 核心包 Makefile & files
│   └── luci-app-mf833u1-sms/              # LuCI 插件 Makefile、JS 视图、rpcd、ACL、菜单
├── imagebuilder/
│   ├── build-r2s-image.sh                 # NanoPi R2S ImageBuilder 本地/Docker 定制脚本
│   ├── packages.txt                       # 镜像默认预装软件包清单
│   └── files/etc/hotplug.d/net/90-mf833u1-wwan # 插棒自动配置 wwan4g（支持 wan / sms-only）
├── scripts/
│   ├── install-r2s.sh                     # 现有 R2S 一键安装双包（兼容 opkg 与 apk）
│   └── setup-r2s-wan.sh                   # 手动切换 --wan / --sms-only 模式
└── R2S_GUIDE.md                           # 保姆级接入与配置指南
```

---

## 快速上手

### 方式 1：在现有 R2S 上安装双 `.ipk` 包（最快）

1. 如修改过源码，先重新打包（几秒出包，macOS/Linux 均无需 OpenWrt SDK）：
   ```bash
   bash build-ipk.sh
   ```
2. 上传到 R2S 并安装：
   ```bash
   scp dist/mf833u1-sms_*.ipk dist/luci-app-mf833u1-sms_*.ipk root@<R2S_IP>:/tmp/
   ssh root@<R2S_IP> '
     opkg update
     opkg install kmod-usb-net-cdc-ether python3-light python3-urllib python3-openssl ca-bundle curl
     opkg install /tmp/mf833u1-sms_*.ipk /tmp/luci-app-mf833u1-sms_*.ipk
   '
   ```
   或者直接传整个仓库跑一键脚本（同时兼容 OpenWrt 25.x `apk`）：
   ```bash
   scp -r . root@<R2S_IP>:/tmp/r2s-MF833U1
   ssh root@<R2S_IP> "sh /tmp/r2s-MF833U1/scripts/install-r2s.sh"
   ```
3. 配置 USB 网卡接口（二选一，注意 R2S LAN 网段不要用 `192.168.0.x`）：
   ```sh
   # 4G 上网（metric=20 备份/主 WAN）+ 短信转发
   sh /tmp/r2s-MF833U1/scripts/setup-r2s-wan.sh --wan

   # 纯短信网关（defaultroute=0, peerdns=0，绝不偷跑 4G 流量）
   sh /tmp/r2s-MF833U1/scripts/setup-r2s-wan.sh --sms-only
   ```
4. 刷新 R2S LuCI 后台，进入 **服务 → MF833U1 4G 短信转发** 即可使用。

---

### 方式 2：定制 NanoPi R2S 开箱即用刷机镜像

#### A. GitHub Actions 云端自动构建（推荐）
将本仓库推送到 GitHub 后，打开 **Actions → Build NanoPi R2S MF833U1 Custom Image → Run workflow**，可按需选择：
- `distro`：`immortalwrt` 或 `openwrt`
- `version`：如 `24.10.1`、`23.05.5`
- `modem_mode`：`wan`（4G 上网+短信） / `sms-only`（纯短信防偷跑流量） / `manual`
- `lan_ip`：默认 `192.168.1.1`（脚本自动拦截 `192.168.0.x` 防冲突）
- `rootfs_size`：默认 `256` MB
- `extra_packages`：额外追加包（如 `luci-theme-argon htop nano`）

构建完成后直接下载 Artifact 中的 `*-friendlyarm_nanopi-r2s-squashfs-sysupgrade.img.gz`，用 BalenaEtcher / Rufus / `dd` 写入 TF 卡插回 R2S 即可开箱即用。

#### B. 本地构建（Linux x86_64 直接跑，macOS 加 `--docker`）
```bash
# macOS (Apple Silicon / Intel) 通过 Docker 构建 ImmortalWrt 24.10.1
bash imagebuilder/build-r2s-image.sh --docker \
  --distro immortalwrt \
  --version 24.10.1 \
  --modem-mode wan \
  --lan-ip 192.168.1.1

# Linux x86_64 原生构建（支持 --mirror 指定国内镜像加速）
bash imagebuilder/build-r2s-image.sh \
  --distro openwrt \
  --version 24.10.1 \
  --modem-mode sms-only \
  --extra-packages "htop nano"
```
产物输出在 `imagebuilder/out/`。

---

## LuCI 插件页面说明

安装 `luci-app-mf833u1-sms` 后，在 LuCI 顶栏 **服务 → MF833U1 4G 短信转发** 包含三个标签页：

1. **状态概览 (`overview`)**：
   - 转发服务 PID / 已启用通道 / USB 网卡与 `wwan4g` 模式，支持一键启动/重启/停止、立即轮询、一键测试推送、直达棒子魔改后台 `mod.html`
   - 实时 4G 射频参数（运营商 SPN、制式与频段、信号格数、RSRP 质量徽章、RSRQ、SINR、PCI/Cell ID、WAN IP、累计流量、未读短信数、自动/锁定 4G/3G 切换）
   - 棒子内部 `:8088` 助手与防限速 `TTL=64` 状态
   - 实时 `logread -e mf833u1-sms` 日志（10 秒自动刷新）
2. **转发设置 (`settings`)**：
   - 全局总开关、棒子 IP、设备标签、轮询间隔、首次跳过旧短信、转发后自动删短信、验证码提取、去重文件路径
   - 推送通道网格列表（飞书 / Telegram / Bark / 钉钉 / 通用 Webhook，支持自由增删通道、行内启停开关、单通道测试与全通道测试）
3. **短信收发 (`sms`)**：
   - 发送中文 Unicode 短信（如发 `CXLL` 到 `10086`）
   - 查看机身 NV / SIM 卡收发短信，自动高亮提取的验证码并提供一键复制，展示每条短信已成功推送的通道徽章，支持确认删除

---

## 常用 CLI 命令

```sh
mf833u1-sms status                      # 查看棒子射频/SIM/TTL JSON 状态
mf833u1-sms sms list --inbox-only       # 仅查看收件箱短信
mf833u1-sms sms send 10086 "CXLL"       # 发送短信
mf833u1-sms test                        # 向所有已启用通道发一条模拟验证码短信
/etc/init.d/mf833u1-sms poll_now        # 发送 SIGUSR1 唤醒守护进程立即查短信
logread -f -e mf833u1-sms               # 实时查看转发日志
```

更详细的避坑与配置说明请参阅 [`R2S_GUIDE.md`](R2S_GUIDE.md)。
