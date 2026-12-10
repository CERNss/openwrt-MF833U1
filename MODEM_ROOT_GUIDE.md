# ZTE MF833U1 (ZX297520V3) 零刷机 Root 解锁、机内魔改与 AT 指令手册

本文档记录 **ZTE MF833U1**（国内版常见大疆 T30/T10 拆机或库存卡托版，固件 `BD_MF833U1V1.0.0B06` / 内部 `BD_CNWKMF833U1V1.0.0B07`，主控 **中兴微 ZX297520V3**）**免拆机、零刷机、零变砖**获取内部 Linux `uid=0` root 权限、固化防限速 TTL=64、隐藏虚拟光盘、部署 `:8088` 助手以及常用 AT 指令（4G 锁频段 / eSIM APDU / 基带刷新）的完整实测方法。

---

## 1. 硬件与系统底细

| 项目 | 实测规格 |
| --- | --- |
| 主控芯片 | 中兴微 **ZX297520V3**（Cortex-A53 32-bit ARMv7 / EABI5） |
| 内部系统 | Linux `3.4.110 armv7l` + `uClibc 0.9.33.2` |
| 内存 / 存储 | 约 `54 MB` RAM；根分区 `/` 与 `/etc_rw_mbb` 均可读写（剩余各约 6 MB） |
| 4G 频段 | **B1 / B3 / B5 / B8 / B38 / B39 / B40 / B41**（全 8 频） |
| 卡槽尺寸 | **Micro-SIM（中卡）** |
| 默认管理 IP | `192.168.0.1/24`（Web 服务为 `zte_topsw_goahead`） |
| 硬件/固件限制（已实锤） | 无 **2G GSM**（`AT+ZGSMBAND` 仅接受 `0`）；无 **VoLTE / IMS 短信**（电信退网地区仅能 4G 上网，无法收发短信） |

---

## 2. USB 模式与 PID 全表（扒自原厂 NV）

| VID:PID | 名称 | 说明 |
| --- | --- | --- |
| `19d2:1705` | `PID_USER_CDROM` | 出厂默认插入时的第一步虚拟光盘 |
| `19d2:1706` | `PID_USER_ECM` | 普通用户模式（仅 CDC_ECM 免驱网卡 + 可选第二步光盘） |
| `19d2:0548` | `PID_TSP_CDROM` | 调试模式第一步光盘（自动切到 `0536`） |
| **`19d2:0536`** | **`PID_TSP_ECM`（推荐）** | **究极复合模式**：同时暴露 **CDC_ECM 网卡 + 3×AT/诊断串口 + USB ADB root shell + Mass Storage** |
| `19d2:0534` | `PID_FACTORY` | 工厂纯串口模式（2×ACM） |
| `19d2:1403` / `1603` | `PID_USER/TSP_RNDIS` | Windows RNDIS 网卡模式 |

---

## 3. 零刷机解锁 `19d2:0536` 与 ADB Root 权限

### 3.1 ZTE `goform` 接口签名机制（`AD` Token）
MF833U1 的 `POST /goform/goform_set_cmd_process` 接口要求携带 `Referer: http://192.168.0.1/index.html` 与动态防重放签名 `AD`：

```python
import hashlib, json, urllib.parse, urllib.request

GW = "http://192.168.0.1"
HDR = {"Referer": f"{GW}/index.html"}

def get_cmd(params):
    q = dict(params, isTest="false")
    url = f"{GW}/goform/goform_get_cmd_process?" + urllib.parse.urlencode(q)
    return json.loads(urllib.request.urlopen(urllib.request.Request(url, headers=HDR), timeout=5).read().decode())

def post_cmd(data):
    ver = get_cmd({"cmd": "wa_inner_version,cr_version,RD", "multi_data": "1"})
    h1 = hashlib.md5((ver.get("wa_inner_version", "") + ver.get("cr_version", "")).encode()).hexdigest()
    ad = hashlib.md5((h1 + ver.get("RD", "")).encode()).hexdigest()
    p = dict(data, isTest="false", AD=ad)
    req = urllib.request.Request(
        f"{GW}/goform/goform_set_cmd_process",
        data=urllib.parse.urlencode(p).encode(),
        headers={**HDR, "Content-Type": "application/x-www-form-urlencoded"},
        method="POST",
    )
    return json.loads(urllib.request.urlopen(req, timeout=8).read().decode())
```

### 3.2 切入复合调试模式（`19d2:0536`）并连入 ADB Root
在 Linux 宿主机 / OpenWrt / Linux 虚拟机（macOS 宿主机因 USB 驱动对复合调试设备支持有限，建议在 Linux 或 VMware Linux 虚拟机中做首次解锁与备份）下：

1. 通过 WebUI 隐藏接口切入调试/ADB 模式（不同小版本固件使用其一即可生效）：
   ```python
   # 常见方式 1：开启调试模式（切到 19d2:0548 -> 19d2:0536）
   post_cmd({"goformId": "SET_DEVICE_MODE", "debug_enable": "1"})

   # 常见方式 2：直接切换 ADB 开关（部分版本生效）
   post_cmd({"goformId": "ADB_MODE_SWITCH", "adb_enable": "1"})
   ```
   *(若已进入串口模式，也可通过 AT 口切模式；`19d2:0536` 模式下 `lsusb` 会看到 `ID 19d2:0536`，接口 `1.0/1.1` 为 CDC_ECM、`1.2~1.4` 为串口、`1.5` 为 ADB。)*
2. 在 Linux 下安装 `android-tools-adb` 并直连：
   ```bash
   adb devices
   adb shell id
   # 输出：uid=0(root) gid=0(root)
   ```

---

## 4. 保命原厂备份（做任何修改前务必先执行！）

拿到 `adb shell` 后，第一步把关键引导分区、工厂射频/IMEI 校准区（`nvfac`/`nvro`/`nvrw`）、完整 NV 表以及原厂 WebUI/脚本拉出来妥善保存（**切勿上传至公开 Git 仓库**，包含设备唯一 IMEI 与射频校准数据）：

```bash
mkdir -p MF833U1_Backup

# 1. 查看分区表
adb shell "cat /proc/mtd"

# 2. 备份 mtd0 ~ mtd7（zloader / uboot / cpurpm / uboot-mirr / nvfac / nvro / nvrw / fotaflag）
for i in 0 1 2 3 4 5 6 7; do
  name=$(adb shell "awk -F'\"' '/^mtd${i}:/{print \$2}' /proc/mtd" | tr -d '\r')
  adb shell "dd if=/dev/mtd${i}ro bs=65536 2>/dev/null" > "MF833U1_Backup/mtd${i}_${name}.bin"
done

# 3. 导出完整原厂 NV 配置快照（约 724 条）
adb shell "nv show" > MF833U1_Backup/nv_dump.txt

# 4. 打包备份原厂 WebUI 与启动/防火墙脚本
adb shell "tar -czf /tmp/orig.tar.gz /usr/zte_web/web /etc/rc /usr/zte/zte_conf/scripts/firewall_init.sh /usr/zte/zte_conf/scripts/zte_debug.sh 2>/dev/null"
adb pull /tmp/orig.tar.gz MF833U1_Backup/web_and_scripts_orig.tar.gz
adb shell "rm -f /tmp/orig.tar.gz"
```

---

## 5. 机内持久化魔改方案（独立存放于 `/etc_rw_mbb/mod/`）

为不污染原厂目录，所有新增魔改程序与配置文件统一放在 `/etc_rw_mbb/mod/`，仅在系统脚本末尾追加轻量钩子。

### 5.1 隐藏第二步虚拟光盘 & 修正 USB 名称（解决 Mac 弹盘 / OpenWrt 误认光驱）
```sh
adb shell '
nv set need_support_cdrom_step2=0
nv set PRODUCT_TSP="ZTE MF833U1 4G"
nv set MANUFACTURER_TSP="ZTE Corporation"
nv save
'
```
*(说明：保留 `cdrom_state=1` 以便兼容跨系统自动切网卡，只关闭第二步虚拟光盘 `need_support_cdrom_step2=0`，拔插后 `ZTEMODEM` 光盘即彻底消失。)*

### 5.2 固化防限速 `TTL = 64`
MF833U1 内核 `/proc/net/ip_tables_targets` 原生内置 `TTL` 目标模块，直接在防火墙初始化脚本末尾挂钩即可在开机和规则重载后持久化生效：

```sh
adb shell '
mount -o remount,rw /
mkdir -p /etc_rw_mbb/mod
echo 64 > /etc_rw_mbb/mod/ttl_fix

grep -q "MF833U1_MOD_TTL" /usr/zte/zte_conf/scripts/firewall_init.sh || cat << "EOF" >> /usr/zte/zte_conf/scripts/firewall_init.sh

# MF833U1_MOD_TTL
if [ -f /etc_rw_mbb/mod/ttl_fix ]; then
  _TTL=$(cat /etc_rw_mbb/mod/ttl_fix 2>/dev/null)
  if [ -n "$_TTL" ] && [ "$_TTL" -gt 0 ] 2>/dev/null; then
    iptables -t mangle -F POSTROUTING 2>/dev/null
    iptables -t mangle -A POSTROUTING -j TTL --ttl-set "$_TTL" 2>/dev/null
  fi
fi
EOF
sync
'
```

### 5.3 交叉编译并部署机内轻量助手 `mf833_modd`（`:8088`）与 `mod.html`
棒子内部是 ARMv7 32 位 + `uClibc`，在 Debian / Ubuntu 上安装软浮点交叉编译器即可编出零依赖静态可执行文件（源码见本仓库 [`modem-mod/mf833_modd.c`](modem-mod/mf833_modd.c) 与 [`modem-mod/mod.html`](modem-mod/mod.html)）：

```bash
# 1. 在 Debian / Ubuntu (x86_64 或 arm64 均可) 编译静态 ARMv7 程序
apt-get update && apt-get install -y gcc-arm-linux-gnueabi
arm-linux-gnueabi-gcc -Os -static -s -o /tmp/mf833_modd modem-mod/mf833_modd.c

# 2. 推送到棒子并挂载到 zte_debug.sh 开机自启
adb shell "mount -o remount,rw / && mkdir -p /etc_rw_mbb/mod"
adb push /tmp/mf833_modd /etc_rw_mbb/mod/mf833_modd
adb push modem-mod/mod.html /usr/zte_web/web/mod.html

adb shell '
chmod 755 /etc_rw_mbb/mod/mf833_modd
grep -q "mf833_modd" /usr/zte/zte_conf/scripts/zte_debug.sh || cat << "EOF" >> /usr/zte/zte_conf/scripts/zte_debug.sh

# MF833U1_MODD
if [ -x /etc_rw_mbb/mod/mf833_modd ] && ! ps | grep -q "[m]f833_modd"; then
  /etc_rw_mbb/mod/mf833_modd </dev/null >/dev/null 2>&1 &
fi
EOF
sync && mount -o remount,ro /
reboot
'
```

`:8088` 助手提供的轻量 HTTP JSON API（已由本仓库的 OpenWrt LuCI 控制台自动调用）：
- `GET /api/sys`：返回当前 TTL 配置与 mangle 激活态、开机秒数、内存余量、USB PID/功能/名称、光盘状态
- `GET /api/ttl?val=64`（允许 `0` / `64` / `65` / `128`，实时生效并持久化）
- `GET /api/cdrom?step2=0`（允许 `0` 隐藏 / `2` 恢复）
- `GET /api/usbname?name=ZTE+MF833U1+4G`
- `GET /api/adb?enable=1`（临时开关 `adb_enable`）
- `GET /api/reboot`（重启棒子）

---

## 6. Linux / OpenWrt 绑定 AT 串口与全套实测 AT 指令手册

### 6.1 无冲突绑定 AT 串口（不干扰 `cdc_ether` 网卡与 ADB）
在 `19d2:0536` 模式下，接口 `1.0/1.1` 由 `cdc_ether` 接管（网卡），接口 `1.2 / 1.3 / 1.4` 为厂商自定义串口类（`ff/ff/ff`）。只需给内核 `option` 驱动动态注册 `19d2 0536`：

```sh
modprobe option
echo "19d2 0536" > /sys/bus/usb-serial/drivers/option1/new_id
```

绑定后串口分工（实测）：
- **`/dev/ttyUSB0`**：AT 指令口（推荐给 `lpac` 与日常 AT 调试使用）
- **`/dev/ttyUSB1`**：第二 AT 指令口（全功能同上）
- **`/dev/ttyUSB2`**：诊断口

*(本仓库已通过 `/etc/hotplug.d/usb/99-mf833u1-serial` 与 `/etc/init.d/mf833u1-sms` 实现开机和热插拔自动绑定。)*

### 6.2 4G 精确锁频段（`AT+ZLTEBAND`，实测 100% 生效）
MF833U1 的 `AT+ZLTEBAND` 接收 9 个十进制字节（按 8 位一组小端位掩码，每个 bit 对应一个 LTE Band，第 `N` 频段对应第 `(N-1)//8` 个字节的 `1 << ((N-1)%8)`）：

| 参数位置 | 对应频段范围 | 常见国内频段位值 |
| --- | --- | --- |
| 第 1 字节 | B1 ~ B8 | `B1=1`, `B3=4`, `B5=16`, `B8=128`（全开 = `1+4+16+128 = 149`） |
| 第 2~4 字节 | B9 ~ B32 | 国内通常为 `0,0,0` |
| 第 5 字节 | B33 ~ B40 | `B38=32`, `B39=64`, `B40=128`（全开 = `32+64+128 = 224`） |
| 第 6 字节 | B41 ~ B48 | `B41=1` |
| 第 7~9 字节 | B49+ | `0,0,0` |

**常用实测命令**：
```text
# 查询当前允许的 LTE 频段掩码
AT+ZLTEBAND?

# 单锁 B3（1800 MHz，电信/联通主力 FDD 频段）
AT+ZLTEBAND=4,0,0,0,0,0,0,0,0

# 单锁 B1 + B3（1 + 4 = 5）
AT+ZLTEBAND=5,0,0,0,0,0,0,0,0

# 单锁 B41（移动 TDD 大带宽）
AT+ZLTEBAND=0,0,0,0,0,1,0,0,0

# 恢复出厂全 8 频（B1/B3/B5/B8/B38/B39/B40/B41）
AT+ZLTEBAND=149,0,0,0,224,1,0,0,0
```
*(修改频段后如需立刻生效，可执行 `AT+CFUN=0` 等 1~2 秒再执行 `AT+CFUN=1`。)*

### 6.3 其余实测可用 AT 指令速查

| 指令 | 实测结果 | 用途 |
| --- | --- | --- |
| `ATI` | `OK` | 查看厂商/版本信息 |
| `AT+CPIN?` | `OK` | 快速判断 SIM/eSIM 卡是否插入及就绪 |
| `AT+CSQ` / `AT+COPS?` | `OK` | 查询信号强度 / 当前注册运营商 |
| `AT+CFUN=0` / `AT+CFUN=1` | `OK` | 关闭/重启射频基带（eSIM 切卡或改频段后用于立即重刷 SIM 并驻网） |
| `AT+ZLOCKCELL` | 支持 | 锁定指定 4G 小区（EARFCN + PCI） |
| `AT+CSIM=?` / `AT+CRSM=?` | `OK` | 底层 SIM 卡 APDU / 文件访问 |
| `AT+CCHO=?` / `AT+CGLA=?` / `AT+CCHC=?` | **`OK`** | **ISO 7816-4 逻辑通道指令（`lpac` 写/切 eSIM 核心依赖）** |
| `AT+ZGSMBAND` | 仅接受 `0` | 确认固件/基带无 2G GSM 支持 |

---

## 7. 一键还原回原厂状态

如需彻底清除机内魔改，通过 ADB 连入棒子执行：

```sh
mount -o remount,rw /
rm -rf /etc_rw_mbb/mod /usr/zte_web/web/mod.html
# 如需彻底恢复脚本，将此前备份的 firewall_init.sh、zte_debug.sh、index.html 覆盖回原位置
nv set need_support_cdrom_step2=2
nv set PRODUCT_TSP="DEMO Mobile Boardband"
nv set MANUFACTURER_TSP="DEMO,Incorporated"
nv save
sync && mount -o remount,ro /
reboot
```
