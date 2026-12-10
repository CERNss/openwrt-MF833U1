#!/bin/sh
# One-step installer for OpenWrt / ImmortalWrt (NanoPi R2S)
# Installs:
#   - USB CDC-ECM driver + minimal Python 3 + CA bundle
#   - mf833u1-sms (CLI + procd SMS forwarder)
#   - luci-app-mf833u1-sms (LuCI web UI, unless --no-luci is passed)

set -eu

INSTALL_LUCI=1
for arg in "$@"; do
	case "$arg" in
		--no-luci) INSTALL_LUCI=0 ;;
	esac
done

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
CORE_IPK="$(ls "$REPO_DIR"/dist/mf833u1-sms_*.ipk 2>/dev/null | head -n 1 || true)"
LUCI_IPK="$(ls "$REPO_DIR"/dist/luci-app-mf833u1-sms_*.ipk 2>/dev/null | head -n 1 || true)"

echo "=== 1. Installing OpenWrt dependencies (CDC-ECM + minimal Python 3 + CA certs) ==="
if command -v opkg >/dev/null 2>&1; then
	opkg update || echo "WARN: opkg update failed (offline?); continuing with cached lists..."
	for pkg in kmod-usb-net-cdc-ether python3-light python3-urllib python3-openssl ca-bundle curl; do
		if ! opkg list-installed | grep -q "^${pkg} "; then
			opkg install "$pkg" || echo "WARN: failed to install $pkg (may already be built-in)"
		fi
	done
elif command -v apk >/dev/null 2>&1; then
	# OpenWrt 25.x / snapshot with apk
	apk update || true
	apk add kmod-usb-net-cdc-ether python3-light python3-urllib python3-openssl ca-bundle curl || true
fi

echo "=== 2. Installing mf833u1-sms service & CLI ==="
if [ -n "$CORE_IPK" ] && [ -f "$CORE_IPK" ] && command -v opkg >/dev/null 2>&1; then
	echo "Installing via IPK: $CORE_IPK"
	opkg install --force-reinstall "$CORE_IPK"
else
	echo "Installing directly from package/mf833u1-sms/files..."
	CORE_SRC="$REPO_DIR/package/mf833u1-sms/files"
	mkdir -p /etc/config /etc/init.d /etc/hotplug.d/net /etc/hotplug.d/usb /etc/mf833u1-sms /usr/bin /usr/libexec/mf833u1-sms
	if [ ! -f /etc/config/mf833u1-sms ]; then
		cp "$CORE_SRC/etc/config/mf833u1-sms" /etc/config/mf833u1-sms
		chmod 600 /etc/config/mf833u1-sms
	else
		echo "Preserving existing /etc/config/mf833u1-sms"
	fi
	cp "$CORE_SRC/etc/init.d/mf833u1-sms" /etc/init.d/mf833u1-sms
	cp "$CORE_SRC/etc/hotplug.d/net/99-mf833u1-sms" /etc/hotplug.d/net/99-mf833u1-sms
	cp "$CORE_SRC/etc/hotplug.d/usb/99-mf833u1-serial" /etc/hotplug.d/usb/99-mf833u1-serial
	cp "$CORE_SRC/usr/bin/mf833u1-sms" /usr/bin/mf833u1-sms
	cp "$REPO_DIR/mf833u1_ctl.py" /usr/libexec/mf833u1-sms/mf833u1_ctl.py
	chmod 755 \
		/etc/init.d/mf833u1-sms \
		/etc/hotplug.d/net/99-mf833u1-sms \
		/etc/hotplug.d/usb/99-mf833u1-serial \
		/usr/bin/mf833u1-sms \
		/usr/libexec/mf833u1-sms/mf833u1_ctl.py
	/etc/init.d/mf833u1-sms enable
fi

if [ "$INSTALL_LUCI" -eq 1 ]; then
	echo "=== 3. Installing luci-app-mf833u1-sms (LuCI Web UI) ==="
	if [ -n "$LUCI_IPK" ] && [ -f "$LUCI_IPK" ] && command -v opkg >/dev/null 2>&1; then
		echo "Installing via IPK: $LUCI_IPK"
		opkg install --force-reinstall "$LUCI_IPK" || echo "WARN: luci-app-mf833u1-sms install failed (is luci-base installed?)"
	else
		LUCI_SRC="$REPO_DIR/package/luci-app-mf833u1-sms"
		if [ -d "$LUCI_SRC" ]; then
			mkdir -p /etc/uci-defaults /usr/libexec/rpcd /usr/share/luci/menu.d /usr/share/rpcd/acl.d /www/luci-static/resources/view/mf833u1-sms
			cp "$LUCI_SRC/root/usr/libexec/rpcd/luci.mf833u1-sms" /usr/libexec/rpcd/luci.mf833u1-sms
			cp "$LUCI_SRC/root/usr/share/luci/menu.d/luci-app-mf833u1-sms.json" /usr/share/luci/menu.d/luci-app-mf833u1-sms.json
			cp "$LUCI_SRC/root/usr/share/rpcd/acl.d/luci-app-mf833u1-sms.json" /usr/share/rpcd/acl.d/luci-app-mf833u1-sms.json
			cp "$LUCI_SRC/htdocs/luci-static/resources/view/mf833u1-sms/"*.js /www/luci-static/resources/view/mf833u1-sms/
			cp "$LUCI_SRC/htdocs/luci-static/resources/view/mf833u1-sms/"*.css /www/luci-static/resources/view/mf833u1-sms/
			chmod 755 /usr/libexec/rpcd/luci.mf833u1-sms
			sh "$LUCI_SRC/root/etc/uci-defaults/40_luci-mf833u1-sms"
			/etc/init.d/rpcd reload 2>/dev/null || /etc/init.d/rpcd restart 2>/dev/null || true
		fi
	fi
fi

echo ""
echo "=== Installation complete! Next steps ==="
echo "1) Configure USB 4G interface on R2S:"
echo "   - 4G WAN + SMS forwarding:   sh $SCRIPT_DIR/setup-r2s-wan.sh --wan"
echo "   - SMS forwarding ONLY:       sh $SCRIPT_DIR/setup-r2s-wan.sh --sms-only"
echo "2) Configure channels in LuCI:  Services -> MF833U1 4G 短信转发 -> 转发设置"
echo "   (or edit /etc/config/mf833u1-sms directly)"
echo "3) Test push immediately:       mf833u1-sms test"
echo "4) Start & check logs:          /etc/init.d/mf833u1-sms restart && logread -e mf833u1-sms"
