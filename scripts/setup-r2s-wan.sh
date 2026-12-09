#!/bin/sh
# Configure ZTE MF833U1 USB CDC-ECM interface on OpenWrt (NanoPi R2S)
# Usage:
#   sh setup-r2s-wan.sh --wan        # 4G USB WAN (DHCP + default route, metric=20, backup/WAN)
#   sh setup-r2s-wan.sh --sms-only   # SMS-only management link (no default route / no DNS hijack)

set -eu

MODE="${1:---wan}"
IFACE_NAME="wwan4g"

case "$MODE" in
	--wan|--sms-only) ;;
	*)
		echo "Usage: $0 [--wan | --sms-only]" >&2
		exit 1
		;;
esac

# 1. Check LAN subnet conflict with MF833U1 (192.168.0.1/24)
LAN_IP="$(uci -q get network.lan.ipaddr || true)"
case "$LAN_IP" in
	192.168.0.*)
		echo "WARNING: Your OpenWrt LAN IP is $LAN_IP, which conflicts with MF833U1 (192.168.0.1/24)!" >&2
		echo "         Please change R2S LAN IP (e.g. 192.168.1.1 or 192.168.2.1) first." >&2
		;;
esac

# 2. Auto-detect ZTE USB CDC-ECM network interface (idVendor == 19d2)
USB_DEV=""
for net in /sys/class/net/*; do
	name="$(basename "$net")"
	[ -d "$net/device" ] || continue
	for p in "$net/device/.." "$net/device/../.."; do
		if [ -f "$p/idVendor" ] && [ "$(cat "$p/idVendor" 2>/dev/null)" = "19d2" ]; then
			USB_DEV="$name"
			break 2
		fi
	done
done

if [ -z "$USB_DEV" ]; then
	echo "ERROR: No ZTE (19d2) USB network interface detected!" >&2
	echo "Make sure MF833U1 is plugged into R2S USB port and kmod-usb-net-cdc-ether is installed:" >&2
	echo "  opkg update && opkg install kmod-usb-net-cdc-ether" >&2
	exit 1
fi

echo "Detected MF833U1 USB network interface: $USB_DEV"

# 3. Configure UCI network interface
uci -q delete "network.$IFACE_NAME" || true
uci set "network.$IFACE_NAME=interface"
uci set "network.$IFACE_NAME.proto=dhcp"
uci set "network.$IFACE_NAME.device=$USB_DEV"

if [ "$MODE" = "--sms-only" ]; then
	# Only get 192.168.0.x link-local route to talk to 192.168.0.1; never hijack internet traffic!
	uci set "network.$IFACE_NAME.defaultroute=0"
	uci set "network.$IFACE_NAME.peerdns=0"
	echo "Mode: --sms-only (defaultroute=0, peerdns=0 — wired WAN stays untouched)"
else
	# 4G WAN with metric=20 (primary if wired WAN is absent, automatic backup if wired WAN has lower metric)
	uci set "network.$IFACE_NAME.defaultroute=1"
	uci set "network.$IFACE_NAME.metric=20"
	echo "Mode: --wan (DHCP WAN, metric=20; TTL=64 is already enforced inside MF833U1)"
fi

uci commit network

# 4. Attach to firewall 'wan' zone if not already present
WAN_ZONE_IDX=""
i=0
while uci -q get "firewall.@zone[$i]" >/dev/null 2>&1; do
	zname="$(uci -q get "firewall.@zone[$i].name" || true)"
	if [ "$zname" = "wan" ]; then
		WAN_ZONE_IDX="$i"
		break
	fi
	i=$((i + 1))
done

if [ -n "$WAN_ZONE_IDX" ]; then
	CUR_NETS="$(uci -q get "firewall.@zone[$WAN_ZONE_IDX].network" || true)"
	case " $CUR_NETS " in
		*" $IFACE_NAME "*) ;;
		*)
			uci add_list "firewall.@zone[$WAN_ZONE_IDX].network=$IFACE_NAME"
			uci commit firewall
			/etc/init.d/firewall reload 2>/dev/null || true
			echo "Added '$IFACE_NAME' to firewall 'wan' zone."
			;;
	esac
fi

/etc/init.d/network reload
echo "Done! Wait ~3 seconds and test: ping -c 2 192.168.0.1 && mf833u1-sms status"
