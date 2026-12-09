# NanoPi R2S (OpenWrt / ImmortalWrt) 接入 ZTE MF833U1 保姆级指南

## 1. 需要自己编译 OpenWrt 固件镜像吗？

- **如果 R2S 已经有 OpenWrt / ImmortalWrt**：**不需要重刷**！装好 `kmod-usb-net-cdc-ether` + Python 最小集 + 本仓库的 `mf833u1-sms` 和 `luci-app-mf833u1-sms` 两个 `.ipk` 包即可。
- **如果想“重刷 TF 卡即带全套环境 + LuCI 插件 + 插棒即用”**：也不用从源码编译！直接用本仓库自带的 **ImageBuilder 脚本** (`imagebuilder/build-r2s-image.sh`) 或 **GitHub Actions** (`.github/workflows/build-r2s-image.yml`)，3~5 分钟即可生成专属 NanoPi R2S 刷机镜像。

---

## 2. 哪些已固化在棒子里？哪些跑在 R2S 上？

| 层级 | 已包含内容 | 断电/重启还在吗？ |
| --- | --- | --- |
| **MF833U1 棒子内部** | `TTL=64` 防限速、隐藏第二步虚拟光盘、`19d2:0536` 免驱 ECM 模式、USB 改名 `ZTE MF833U1 4G`、轻量助手 `:8088` 与魔改后台 `http://192.168.0.1/mod.html` | **全部固化在棒子 Flash 里**，拔电/重启/换设备全都在 |
| **NanoPi R2S (OpenWrt)** | 4G USB 网卡接口 (`wwan4g`) + `mf833u1-sms` (`procd` 守护进程) + `luci-app-mf833u1-sms` (LuCI 网页管理) | **全部存在 R2S `/etc` 与开机自启里**，R2S 重启自动拉起，棒子热插拔自动重连 |

---

## 3. 安装步骤（三选一）

### 方式 A：直接安装双 `.ipk` 包（现有 R2S 最推荐）

1. 在本仓库内构建（已自带最新预构建包，修改源码后重新运行即可）：
   ```bash
   bash build-ipk.sh
   # 产物：
   #   dist/mf833u1-sms_1.0.0-1_all.ipk
   #   dist/luci-app-mf833u1-sms_1.0.0-1_all.ipk
   ```
2. 上传到 R2S（或在 LuCI → **系统 → 软件包 → 上传软件包** 依次上传两个 `.ipk`）：
   ```bash
   scp dist/mf833u1-sms_*.ipk dist/luci-app-mf833u1-sms_*.ipk root@<R2S_IP>:/tmp/
   ```
3. SSH 登录 R2S 安装依赖与双包：
   ```sh
   opkg update
   opkg install kmod-usb-net-cdc-ether python3-light python3-urllib python3-openssl ca-bundle curl
   opkg install /tmp/mf833u1-sms_*.ipk /tmp/luci-app-mf833u1-sms_*.ipk
   ```
   *(注：如果 R2S 刷的是 OpenWrt 25.x `apk` 版本，请用方式 B 的 `install-r2s.sh`。)*

### 方式 B：一键脚本直接部署

```bash
scp -r . root@<R2S_IP>:/tmp/r2s-MF833U1
ssh root@<R2S_IP> "sh /tmp/r2s-MF833U1/scripts/install-r2s.sh"
```

### 方式 C：直接生成开箱即用的 R2S 刷机镜像

```bash
# macOS 使用 Docker 一键构建（Linux x86_64 去掉 --docker 即可原生构建）
bash imagebuilder/build-r2s-image.sh --docker --distro immortalwrt --version 24.10.1 --modem-mode wan
```
或直接推送到 GitHub 在 Actions 中触发 **Build NanoPi R2S MF833U1 Custom Image**，下载 `*-squashfs-sysupgrade.img.gz` 刷入 TF 卡。

---

## 4. 在 R2S 上配置 MF833U1 网卡接口

> **网段避坑提醒**：MF833U1 管理 IP 是 `192.168.0.1/24`。请确保你的 R2S LAN IP **不是** `192.168.0.x`（默认 `192.168.1.1` 或 `192.168.2.1` 就完全不冲突）。

*(若刷的是方式 C 定制镜像，插入棒子后热插拔脚本会自动按构建时选定的模式配置 `wwan4g`，也可随时用下方命令切换。)*

### 场景 1：既当 4G WAN 上网，又当短信转发（`--wan`）
```sh
sh /tmp/r2s-MF833U1/scripts/setup-r2s-wan.sh --wan
# 若使用定制镜像，脚本已预置在：
# sh /usr/share/mf833u1-sms/setup-r2s-wan.sh --wan
```
- 自动识别 ZTE (`19d2`) 网卡名（R2S 上通常是 `eth2` 或 `usb0`），创建 DHCP 接口 `wwan4g`，跃点数 `metric=20`（有线主 WAN 在时自动当备份，无有线主 WAN 时自动走 4G 上网），并自动加入 `wan` 防火墙区域。
- 棒子内部已固化 `TTL=64`，R2S 无需再配任何防限速防火墙规则。

### 场景 2：只当短信转发网关，绝不偷跑 4G 流量（`--sms-only`）
```sh
sh /tmp/r2s-MF833U1/scripts/setup-r2s-wan.sh --sms-only
```
- 设置 `defaultroute=0` 和 `peerdns=0`，只建立 R2S 到 `192.168.0.1` 的直连路由，家里宽带路由 100% 不受影响。

验证连通性：
```sh
mf833u1-sms status
```

---

## 5. 配置短信转发（支持 LuCI 网页配置或命令行配置）

### 方式 1：LuCI 网页端（推荐）
打开 R2S LuCI 后台 → **服务 → MF833U1 4G 短信转发**：
- **状态概览**：查看实时 4G 信号（RSRP/RSRQ/SINR/频段）、TTL 状态、服务状态与运行日志
- **转发设置**：打开总开关，编辑并启用飞书 / Telegram / Bark / 钉钉 / 通用 Webhook，点击 **保存并应用** 后直接点 **测试推送**
- **短信收发**：查看收件箱、一键复制验证码、删除短信或向 `10086` 等号码发送短信

### 方式 2：直接编辑 `/etc/config/mf833u1-sms`

- 先把全局总开关打开：`option enabled '1'`
- 以下四个平台可**任意单开或多开**，每个通道独立失败重试，互不阻塞：

#### 1) 飞书（支持签名校验）
```uci
config target 'feishu'
	option enabled '1'
	option type 'feishu'
	option url 'https://open.feishu.cn/open-apis/bot/v2/hook/你的HOOK_ID'
	option secret '可选_开启签名校验时填这里'
```

#### 2) Telegram（支持自建反代 / R2S 代理）
```uci
config target 'telegram'
	option enabled '1'
	option type 'telegram'
	option bot_token '123456:ABC-DEF...'
	option chat_id '你的数字ChatID'
	option api_base 'https://api.telegram.org'
	option proxy 'http://127.0.0.1:7890'
```
*(若 R2S 已开透明代理，`proxy` 留空即可；也支持 `socks5h://127.0.0.1:1080`。)*

#### 3) Bark（iOS 验证码神器，自动提取验证码 + 一键复制）
```uci
config target 'bark'
	option enabled '1'
	option type 'bark'
	option server 'https://api.day.app'
	option key '你的BarkKey'
	option group 'MF833U1'
	option level 'timeSensitive'
	option auto_copy '1'
```

#### 4) 钉钉（支持加签 `SEC...`）
```uci
config target 'dingtalk'
	option enabled '1'
	option type 'dingtalk'
	option url 'https://oapi.dingtalk.com/robot/send?access_token=你的TOKEN'
	option secret 'SEC你的加签密钥'
```

---

## 6. 测试推送与常用运维命令

```sh
# 1. 不等真短信，立即发一条带验证码的模拟短信测试所有已启用通道
mf833u1-sms test

# 2. 启动并确认开机自启
/etc/init.d/mf833u1-sms enable
/etc/init.d/mf833u1-sms restart

# 3. 查看实时转发日志
logread -f -e mf833u1-sms

# 4. 手动查看棒子信号 / 收件箱 / 发短信
mf833u1-sms status
mf833u1-sms sms list --inbox-only
mf833u1-sms sms send 10086 "CXLL"

# 5. 立即唤醒守护进程查一次新短信
/etc/init.d/mf833u1-sms poll_now
```

### 内置防坑特性一览
- **绕过 R2S 代理直连棒子**：请求 `192.168.0.1` 时强制禁用 HTTP 代理，防止 OpenClash / PassWall 劫持内网管理 IP；
- **过滤发件箱/草稿**：默认只转发收件箱短信（`tag 0/1`），不会把棒子发出的短信或发送失败记录当成新短信乱转发；
- **长短信拼合等待**：检测到 `received_all_concat_sms=0` 时自动等待分片收齐再转发；
- **开机不丢短信、重启不重发**：去重记录原子写入 `/etc/mf833u1-sms/seen.json`（仅在收到新短信时写盘，不损耗 R2S TF 卡）；`skip_existing` 仅在首次初始化生效，后续 R2S 重启会自动补推停机期间收到的新短信；
- **防爆仓可选**：若长期无人值守收验证码，可在配置中把 `option auto_delete '1'` 打开，所有启用通道都推送成功后自动删除该条短信，避免 SIM/机身满载拒收。
