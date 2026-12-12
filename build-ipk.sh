#!/usr/bin/env bash
set -euo pipefail

# Build clean OpenWrt .ipk packages (Architecture: all) on macOS or Linux without OpenWrt SDK:
#   1. dist/mf833u1-sms_<ver>_all.ipk
#   2. dist/luci-app-mf833u1-sms_<ver>_all.ipk
# Uses Python tarfile (USTAR format, uid/gid=0) to avoid macOS xattr/PAX incompatibilities with opkg.

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PKG_VERSION="${PKG_VERSION:-1.0.0}"
PKG_RELEASE="${PKG_RELEASE:-1}"
PKG_ARCH="all"
OUT_DIR="$SCRIPT_DIR/dist"

mkdir -p "$OUT_DIR"

python3 - "$SCRIPT_DIR" "${PKG_VERSION}-${PKG_RELEASE}" "$PKG_ARCH" "$OUT_DIR" << 'PY'
import io
import os
import sys
import tarfile
import time

script_dir, pkg_ver, pkg_arch, out_dir = sys.argv[1:5]
mtime = int(time.time())


def add_bytes(tf, arcname, data, mode=0o644):
    ti = tarfile.TarInfo(name=arcname)
    ti.size = len(data)
    ti.mode = mode
    ti.uid = 0
    ti.gid = 0
    ti.uname = "root"
    ti.gname = "root"
    ti.mtime = mtime
    tf.addfile(ti, io.BytesIO(data))


def add_dir(tf, arcname, mode=0o755):
    ti = tarfile.TarInfo(name=arcname)
    ti.type = tarfile.DIRTYPE
    ti.mode = mode
    ti.uid = 0
    ti.gid = 0
    ti.uname = "root"
    ti.gname = "root"
    ti.mtime = mtime
    tf.addfile(ti)


def build_ipk(pkg_name, section, depends, description, dirs, file_map, conffiles="", postinst="", prerm="", postrm=""):
    data_buf = io.BytesIO()
    installed_size = 0
    with tarfile.open(fileobj=data_buf, mode="w:gz", format=tarfile.USTAR_FORMAT) as tf:
        for d in dirs:
            add_dir(tf, d)
        for src, dst, mode in file_map:
            raw = open(src, "rb").read()
            installed_size += len(raw)
            add_bytes(tf, dst, raw, mode=mode)
    data_tar_gz = data_buf.getvalue()

    control_txt = (
        f"Package: {pkg_name}\n"
        f"Version: {pkg_ver}\n"
        f"Depends: {depends}\n"
        f"Section: {section}\n"
        f"Architecture: {pkg_arch}\n"
        f"Installed-Size: {installed_size}\n"
        f"Description: {description}\n"
    ).encode("utf-8")

    ctrl_buf = io.BytesIO()
    with tarfile.open(fileobj=ctrl_buf, mode="w:gz", format=tarfile.USTAR_FORMAT) as tf:
        add_bytes(tf, "./control", control_txt, mode=0o644)
        if conffiles:
            add_bytes(tf, "./conffiles", conffiles.encode("utf-8"), mode=0o644)
        if postinst:
            add_bytes(tf, "./postinst", postinst.encode("utf-8"), mode=0o755)
        if prerm:
            add_bytes(tf, "./prerm", prerm.encode("utf-8"), mode=0o755)
        if postrm:
            add_bytes(tf, "./postrm", postrm.encode("utf-8"), mode=0o755)
    control_tar_gz = ctrl_buf.getvalue()

    out_ipk = os.path.join(out_dir, f"{pkg_name}_{pkg_ver}_{pkg_arch}.ipk")
    with tarfile.open(out_ipk, mode="w:gz", format=tarfile.USTAR_FORMAT) as tf:
        add_bytes(tf, "./debian-binary", b"2.0\n", mode=0o644)
        add_bytes(tf, "./control.tar.gz", control_tar_gz, mode=0o644)
        add_bytes(tf, "./data.tar.gz", data_tar_gz, mode=0o644)

    print(f"Built IPK: {out_ipk} ({os.path.getsize(out_ipk)} bytes)")


# 1. Core package: mf833u1-sms
core_files = os.path.join(script_dir, "package", "mf833u1-sms", "files")
build_ipk(
    pkg_name="mf833u1-sms",
    section="net",
    depends="python3-light, python3-urllib, python3-openssl, ca-bundle",
    description="ZTE MF833U1 4G Modem CLI & procd SMS Forwarder (Feishu/Telegram/Bark/DingTalk)",
    dirs=[
        "./etc",
        "./etc/config",
        "./etc/init.d",
        "./etc/hotplug.d",
        "./etc/hotplug.d/net",
        "./etc/hotplug.d/usb",
        "./etc/mf833u1-sms",
        "./usr",
        "./usr/bin",
        "./usr/libexec",
        "./usr/libexec/mf833u1-sms",
    ],
    file_map=[
        (os.path.join(core_files, "etc/config/mf833u1-sms"), "./etc/config/mf833u1-sms", 0o600),
        (os.path.join(core_files, "etc/init.d/mf833u1-sms"), "./etc/init.d/mf833u1-sms", 0o755),
        (os.path.join(core_files, "etc/hotplug.d/net/99-mf833u1-sms"), "./etc/hotplug.d/net/99-mf833u1-sms", 0o755),
        (os.path.join(core_files, "etc/hotplug.d/usb/99-mf833u1-serial"), "./etc/hotplug.d/usb/99-mf833u1-serial", 0o755),
        (os.path.join(core_files, "usr/bin/mf833u1-sms"), "./usr/bin/mf833u1-sms", 0o755),
        (os.path.join(script_dir, "mf833u1_ctl.py"), "./usr/libexec/mf833u1-sms/mf833u1_ctl.py", 0o755),
    ],
    conffiles="/etc/config/mf833u1-sms\n",
    postinst="""#!/bin/sh
[ -n "${IPKG_INSTROOT}" ] && exit 0
mkdir -p /etc/mf833u1-sms
chmod 600 /etc/config/mf833u1-sms 2>/dev/null || true
/etc/init.d/mf833u1-sms enable 2>/dev/null || true
echo "mf833u1-sms installed. Edit /etc/config/mf833u1-sms or open LuCI -> Services -> MF833U1."
exit 0
""",
    prerm="""#!/bin/sh
[ -n "${IPKG_INSTROOT}" ] && exit 0
/etc/init.d/mf833u1-sms stop 2>/dev/null || true
/etc/init.d/mf833u1-sms disable 2>/dev/null || true
exit 0
""",
)

# 2. LuCI package: luci-app-mf833u1-sms
luci_pkg = os.path.join(script_dir, "package", "luci-app-mf833u1-sms")
luci_root = os.path.join(luci_pkg, "root")
luci_htdocs = os.path.join(luci_pkg, "htdocs")
build_ipk(
    pkg_name="luci-app-mf833u1-sms",
    section="luci",
    depends="mf833u1-sms, luci-base, rpcd",
    description="LuCI web interface for ZTE MF833U1 4G Modem status, SMS & multi-channel forwarder",
    dirs=[
        "./etc",
        "./etc/uci-defaults",
        "./usr",
        "./usr/libexec",
        "./usr/libexec/rpcd",
        "./usr/share",
        "./usr/share/luci",
        "./usr/share/luci/menu.d",
        "./usr/share/rpcd",
        "./usr/share/rpcd/acl.d",
        "./www",
        "./www/luci-static",
        "./www/luci-static/resources",
        "./www/luci-static/resources/view",
        "./www/luci-static/resources/view/mf833u1-sms",
    ],
    file_map=[
        (os.path.join(luci_root, "etc/uci-defaults/40_luci-mf833u1-sms"), "./etc/uci-defaults/40_luci-mf833u1-sms", 0o755),
        (os.path.join(luci_root, "usr/libexec/rpcd/luci.mf833u1-sms"), "./usr/libexec/rpcd/luci.mf833u1-sms", 0o755),
        (os.path.join(luci_root, "usr/share/luci/menu.d/luci-app-mf833u1-sms.json"), "./usr/share/luci/menu.d/luci-app-mf833u1-sms.json", 0o644),
        (os.path.join(luci_root, "usr/share/rpcd/acl.d/luci-app-mf833u1-sms.json"), "./usr/share/rpcd/acl.d/luci-app-mf833u1-sms.json", 0o644),
        (os.path.join(luci_htdocs, "luci-static/resources/view/mf833u1-sms/common.js"), "./www/luci-static/resources/view/mf833u1-sms/common.js", 0o644),
        (os.path.join(luci_htdocs, "luci-static/resources/view/mf833u1-sms/style.css"), "./www/luci-static/resources/view/mf833u1-sms/style.css", 0o644),
        (os.path.join(luci_htdocs, "luci-static/resources/view/mf833u1-sms/overview.js"), "./www/luci-static/resources/view/mf833u1-sms/overview.js", 0o644),
        (os.path.join(luci_htdocs, "luci-static/resources/view/mf833u1-sms/settings.js"), "./www/luci-static/resources/view/mf833u1-sms/settings.js", 0o644),
        (os.path.join(luci_htdocs, "luci-static/resources/view/mf833u1-sms/sms.js"), "./www/luci-static/resources/view/mf833u1-sms/sms.js", 0o644),
        (os.path.join(luci_htdocs, "luci-static/resources/view/mf833u1-sms/esim.js"), "./www/luci-static/resources/view/mf833u1-sms/esim.js", 0o644),
        (os.path.join(luci_htdocs, "luci-static/resources/view/mf833u1-sms/jsqr.min.js"), "./www/luci-static/resources/view/mf833u1-sms/jsqr.min.js", 0o644),
        (os.path.join(luci_htdocs, "luci-static/resources/view/mf833u1-sms/logs.js"), "./www/luci-static/resources/view/mf833u1-sms/logs.js", 0o644),
    ],
    postinst="""#!/bin/sh
[ -n "${IPKG_INSTROOT}" ] && exit 0
if [ -x /etc/uci-defaults/40_luci-mf833u1-sms ]; then
	/etc/uci-defaults/40_luci-mf833u1-sms && rm -f /etc/uci-defaults/40_luci-mf833u1-sms
fi
rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache/ 2>/dev/null || true
/etc/init.d/rpcd reload 2>/dev/null || /etc/init.d/rpcd restart 2>/dev/null || true
echo "luci-app-mf833u1-sms installed. Refresh LuCI -> Services -> MF833U1 4G 短信转发."
exit 0
""",
    postrm="""#!/bin/sh
[ -n "${IPKG_INSTROOT}" ] && exit 0
rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache/ 2>/dev/null || true
/etc/init.d/rpcd reload 2>/dev/null || /etc/init.d/rpcd restart 2>/dev/null || true
exit 0
""",
)
PY
