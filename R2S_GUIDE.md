# NanoPi R2S (OpenWrt / ImmortalWrt) 接入 ZTE MF833U1 保姆级指南

本指南覆盖 **NanoPi R2S + ZTE MF833U1** 从刷机选包、SD 卡全容量扩容、4G 网卡配置、多通道短信转发到 **`lpac` eSIM 远程写卡切卡** 的完整流程与实机避坑总结。

---

## 1. 需要自己从源码编译 OpenWrt 固件吗？

**不需要！**

- **已有 OpenWrt / ImmortalWrt 系统**：直接装驱动 + 本仓库插件即可；
- **打算重刷 TF 卡（推荐）**：直接用官方网页版 **Firmware Selector**（`firmware-selector.immortalwrt.org` 或 `firmware-selector.openwrt.org`），机型选 `FriendlyARM NanoPi R2S`，下载 `SQUASHFS` combined 镜像。

在 Firmware Selector 的 **Installed Packages** 框末尾追加空格后粘贴以下包名（2 分钟在线出镜像）：

```text
kmod-usb-net-cdc-ether usb-modeswitch kmod-usb-serial-option python3-light python3-urllib python3-openssl curl usbutils lpac
```

- **版本选择建议**：
  - **ImmortalWrt `25.12.x`（`apk` 包管理器）**：内核新、官方源自带 `lpac 2.3.0`，用本仓库 `scripts/install-r2s.sh` 一键脚本安装即可；
  - **ImmortalWrt / OpenWrt `24.10.x`（`opkg` 包管理器）**：第三方 `.ipk` 插件生态最全，可直接上传/安装本仓库生成的双 `.ipk` 包。

---

## 2. 哪些固化在棒子里？哪些跑在 R2S 上？

| 层级 | 已包含内容 | 断电/重启还在吗？ |
| --- | --- | --- |
| **MF833U1 棒子内部** | `TTL=64` 防限速、隐藏第二步虚拟光盘、`19d2:0536` 免驱 ECM + 3×AT 串口 + ADB 模式、USB 改名 `ZTE MF833U1 4G`、轻量助手 `:8088` | **全部固化在棒子 Flash 里**，拔电/换机全都在 |
| **NanoPi R2S (OpenWrt)** | 4G USB 网卡 (`wwan4g`) + `19d2:0536` AT 串口自动绑定 + `mf833u1-sms` 守护进程 + `luci-app-mf833u1-sms` 4 页网页控制台 + `lpac` eSIM 工具 | **全部存在 R2S `/etc` 与 `/overlay` 里**，重启自动拉起 |

---

## 3. 安装步骤

### 方式 A：ImmortalWrt 25.12+ (`apk`) 或通用一键脚本部署（推荐）

```bash
scp -r . root@<R2S_IP>:/tmp/openwrt-MF833U1
ssh root@<R2S_IP> "sh /tmp/openwrt-MF833U1/scripts/install-r2s.sh"
```

### 方式 B：OpenWrt / ImmortalWrt 23.05 / 24.10 (`opkg`) 安装双 `.ipk`

```bash
# 本地构建最新双 .ipk（无需 OpenWrt SDK）
bash build-ipk.sh

scp dist/mf833u1-sms_*.ipk dist/luci-app-mf833u1-sms_*.ipk root@<R2S_IP>:/tmp/
ssh root@<R2S_IP> '
  opkg update
  opkg install kmod-usb-net-cdc-ether kmod-usb-serial-option python3-light python3-urllib python3-openssl ca-bundle curl lpac
  opkg install /tmp/mf833u1-sms_*.ipk /tmp/luci-app-mf833u1-sms_*.ipk
'
```

### 方式 C：ImageBuilder / GitHub Actions 定制开箱即用镜像

```bash
# macOS 使用 Docker 一键构建（Linux x86_64 去掉 --docker 原生构建）
bash imagebuilder/build-r2s-image.sh --docker --distro immortalwrt --version 24.10.1 --modem-mode wan --lan-ip 192.168.23.1
```

---

## 4. R2S SD 卡扩容到全容量（SquashFS Extroot，防踩坑必看）

NanoPi R2S 刷完默认 SquashFS 镜像后 `/overlay` 只有约 `287 MB`，建议将 TF 卡剩余空间划为 `/dev/mmcblk0p3` 做 `extroot`（保留原 `p1`/`p2` 作安全兜底）。

> **极其重要（RK3328 引导区防变砖警告）**：
> Rockchip RK3328 的引导程序 `idbloader`、`u-boot.img` 与 `trust.img` 存放在扇区 **`64 ~ 32767`**（位于 `mmcblk0p1` 起始扇区 `65536` 之前）。
> 用 `fdisk` 新建第 3 分区时，`fdisk` 默认起始扇区会给 **`2048`**——**千万不要直接回车用默认 `2048`**，否则格式化会抹掉 U-Boot 导致无法开机！
> **必须手动输入 `mmcblk0p2` 结束扇区 + 1**（例如 `p2` 结束于 `745471`，则 `p3` 起始扇区填 **`745472`**）。

标准操作步骤（SSH 登录 R2S 执行）：

```sh
# 1. 先查看 mmcblk0p2 的 End 扇区号（假设为 745471，下一扇区为 745472）
fdisk -l /dev/mmcblk0

# 2. 创建主分区 3（务必把 745472 替换为你实际的 p2 End + 1！）
printf 'n\np\n3\n745472\n\nw\n' | fdisk /dev/mmcblk0
partx -a /dev/mmcblk0

# 3. 格式化为 ext4（断电更稳）并写入 fstab extroot
mkfs.ext4 -F -L extroot /dev/mmcblk0p3
P3_UUID="$(block info /dev/mmcblk0p3 | sed -n 's/.*UUID="\([^"]*\)".*/\1/p')"
uci set fstab.extroot=mount
uci set fstab.extroot.uuid="$P3_UUID"
uci set fstab.extroot.target='/overlay'
uci set fstab.extroot.enabled='1'
uci commit fstab

# 4. 克隆现有 /overlay 到 p3（保留所有已装插件与配置）
mkdir -p /tmp/extroot
mount -t ext4 /dev/mmcblk0p3 /tmp/extroot
tar -C /overlay -cf - . | tar -C /tmp/extroot -xf -
rm -rf /tmp/extroot/work && mkdir -p /tmp/extroot/work
sync && umount /tmp/extroot && rmdir /tmp/extroot

# 5. 重启后执行 df -h，确认 / 和 /overlay 已扩容至整张 SD 卡容量
reboot
```

---

## 5. 配置 MF833U1 网卡接口（4G 上网 vs 纯短信防偷跑）

> **网段避坑提醒**：MF833U1 管理 IP 为 `192.168.0.1/24`，请确保 R2S LAN 网段**不是** `192.168.0.x`（如 `192.168.23.1` 或 `192.168.1.1`）。

插上棒子后，可直接在 LuCI **概览与棒子控制** 一键切换，或在 SSH 运行：

```sh
# 场景 1：4G WAN 上网 + 短信转发（metric=20，有线主 WAN 在时自动当备份，无有线时直接走 4G）
sh scripts/setup-r2s-wan.sh --wan

# 场景 2：纯短信网关（defaultroute=0, peerdns=0，只通 192.168.0.1，绝不偷跑 4G 流量）
sh scripts/setup-r2s-wan.sh --sms-only
```

---

## 6. 在 LuCI 网页配置短信转发（支持四平台多开）

打开 `http://<R2S_IP>` → **服务 → MF833U1 4G 控制台 → 转发设置**：
- 在「基础设置」打开总开关，在「推送通道列表」可同时启用多个通道，各通道独立重试互不阻塞；
- 点击右下角 **保存并应用** 后，直接点顶部 **一键测试推送** 即可验证。

各平台关键参数参考（也可直接编辑 `/etc/config/mf833u1-sms`）：

| 平台 | 必填参数 | 可选增强项 |
| --- | --- | --- |
| **飞书 (`feishu`)** | `url`（自定义机器人 Webhook） | `secret`（勾选「签名校验」时填入，自动 HMAC-SHA256 加签）、`proxy` |
| **Telegram (`telegram`)** | `bot_token` + `chat_id` | `api_base`（可填 Cloudflare Worker 反代域名）、`proxy`（支持 `http://` 与 `socks5h://`） |
| **Bark (`bark`)** | `key`（设备 Key） | `server`（默认 `https://api.day.app`，支持自建）、`level='timeSensitive'`、`auto_copy='1'`（自动提取验证码一键复制） |
| **钉钉 (`dingtalk`)** | `url`（机器人 Webhook） | `secret`（`SEC...` 加签密钥）、`proxy` |
| **通用 Webhook (`generic`)** | `url` | `bearer_token`（`Authorization: Bearer ...`）、`proxy` |

---

## 7. eSIM 远程写卡与一卡多号切卡指南（`lpac`）

### 7.1 硬件准备
- MF833U1 无板载 eUICC 芯片，需要插入一张**实体可写 eSIM 卡**（eUICC 转实体卡），例如：
  - **520eSIM U3**（ST 意法半导体 460K，约存 15 个 Profile，推荐）或 **520eSIM U1**（英飞凌 210K）；
  - **9eSIM** / **ESTKme** 等标准 GSMA SGP.22（支持 EasyEUICC / Nekoko / `lpac`）无锁白卡。
- **卡槽尺寸**：MF833U1 为 **Micro-SIM（中卡）** 卡槽，掰三合一卡板时掰到中卡一圈直接插入即可。

### 7.2 串口与超时配置（本插件已自动处理）
- `mf833u1-sms` 安装后已自带 `/etc/hotplug.d/usb/99-mf833u1-serial` 与启动钩子，开机或热插拔棒子时会自动把 `19d2:0536` 绑定到 `option1` 驱动，暴露 `/dev/ttyUSB0` 与 `/dev/ttyUSB1`（不影响 `eth2` 网卡）；
- `luci-app-mf833u1-sms` 的 `uci-defaults` 会自动把 `rpcd` 超时调至 `120s`、`uhttpd` 超时调至 `150s`，确保远程从 SM-DP+ 下载 eSIM Profile 不会中途超时。

### 7.3 在 LuCI 网页使用 eSIM 管理
进入 **服务 → MF833U1 4G 控制台 → eSIM 管理**：
1. 确认顶部 `lpac` 状态为已安装，AT 串口为 `/dev/ttyUSB0`（如海外 SM-DP+ 需代理，点开「高级配置」填写代理地址后保存）；
2. 点击 **读取芯片 & 列表**，确认已读出芯片 `EID` 和剩余 `NVRAM` 容量；
3. **空中写新 eSIM**：
   - 直接粘贴运营商给的激活码 `LPA:1$SM-DP+$MatchingID`（实时解析预览），或直接拖入/粘贴二维码截图；
   - 点击 **开始写入 eSIM** 等待几十秒完成写入；
4. **一键切卡**：在 Profile 列表中点击 **启用并切卡**，后端会自动执行 `AT+CFUN=0 → AT+CFUN=1` 刷新基带，约 5~10 秒后即可在「概览与棒子控制」看到新卡注册 4G，并在「短信收发」或推送通道中自动接收验证码；
5. **通知队列**：部分海外运营商删除或切换 Profile 后要求上报 Notification，展开底部的「运营商通知队列」点击 **全部上报并清理** 即可。

### 7.4 SSH 手动 `lpac` 排错命令
```sh
# 直接调用原生二进制（跳过 OpenWrt /usr/bin/lpac 的默认 uqmi 包装脚本）
LPAC_APDU=at LPAC_APDU_AT_DEVICE=/dev/ttyUSB0 LPAC_HTTP=curl /usr/lib/lpac chip info
LPAC_APDU=at LPAC_APDU_AT_DEVICE=/dev/ttyUSB0 LPAC_HTTP=curl /usr/lib/lpac profile list
```

---

## 8. 常见问题排错

1. **为什么 Mac 浏览器直接打不开 `http://192.168.0.1/mod.html`？**
   - 棒子插在 R2S 后面后，Mac 如果同时连着 Wi-Fi，访问 `192.168.0.1` 会走 Wi-Fi 默认网关。
   - **推荐做法**：直接在 R2S LuCI（`http://<R2S_IP>` → **概览与棒子控制**）里操作，原 `mod.html` 的所有控制功能（TTL / 隐藏光盘 / 漫游 / USB 改名 / 重启）均已内置；若确需直访 `192.168.0.1`，可在 Mac 终端执行 `sudo route add -net 192.168.0.0/24 <R2S_IP>`。
2. **OpenWrt `python3-light` 报 `unknown encoding: idna`？**
   - `mf833u1_ctl.py` 已内置 ASCII `idna` 编码兜底注册，无需额外安装 `python3-codecs`。
3. **电信卡有 4G 信号但收不到短信 / 某些海外卡一直 `NO_SERVICE`？**
   - MF833U1 固件不支持 VoLTE/IMS 短信，也不支持 2G GSM；收发短信请使用 **移动 / 联通卡** 或 **支持国内 4G 漫游的海外 SIM/eSIM**。
4. **查看实时日志与服务状态**：
   ```sh
   logread -f -e mf833u1-sms
   ubus call luci.mf833u1-sms status
   ubus call luci.mf833u1-sms esim_status
   ```
