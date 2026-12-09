#!/usr/bin/env bash
set -euo pipefail

# Build a plug-and-play NanoPi R2S (rockchip/armv8, friendlyarm_nanopi-r2s)
# OpenWrt / ImmortalWrt firmware image with ZTE MF833U1 drivers, mf833u1-sms,
# and luci-app-mf833u1-sms pre-installed.

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

DISTRO="${DISTRO:-immortalwrt}"          # immortalwrt | openwrt
VERSION="${VERSION:-24.10.1}"            # e.g. 24.10.1, 24.10.0, 23.05.5
TARGET="rockchip"
SUBTARGET="armv8"
PROFILE="friendlyarm_nanopi-r2s"
MODEM_MODE="${MODEM_MODE:-wan}"          # wan | sms-only | manual
LAN_IP="${LAN_IP:-192.168.1.1}"          # MUST NOT be 192.168.0.x (conflicts with MF833U1)
HOSTNAME="${HOSTNAME:-R2S-MF833U1}"
ROOTFS_SIZE="${ROOTFS_SIZE:-256}"        # MB
EXTRA_PACKAGES="${EXTRA_PACKAGES:-}"
MIRROR="${MIRROR:-}"                     # Optional base URL override
USE_DOCKER=0

usage() {
	cat <<EOF
Usage: $(basename "$0") [options]

Options:
  --distro <immortalwrt|openwrt>   Firmware distribution (default: $DISTRO)
  --version <ver>                  Release version (default: $VERSION)
  --modem-mode <wan|sms-only|manual>
                                   Default MF833U1 auto-bind mode (default: $MODEM_MODE)
  --lan-ip <ip>                    Default R2S LAN IP, must not be 192.168.0.x (default: $LAN_IP)
  --hostname <name>                Default R2S hostname (default: $HOSTNAME)
  --rootfs-size <MB>               Rootfs partition size in MB (default: $ROOTFS_SIZE)
  --extra-packages "<pkgs>"        Extra packages to include (space-separated)
  --mirror <url>                   Custom downloads base URL (e.g. https://mirrors.pku.edu.cn/immortalwrt)
  --docker                         Run build inside a Linux x86_64 Docker container (for macOS/ARM hosts)
  -h, --help                       Show this help
EOF
}

ORIG_ARGS=("$@")
while [ $# -gt 0 ]; do
	case "$1" in
		--distro)         DISTRO="$2"; shift 2 ;;
		--version)        VERSION="$2"; shift 2 ;;
		--modem-mode)     MODEM_MODE="$2"; shift 2 ;;
		--lan-ip)         LAN_IP="$2"; shift 2 ;;
		--hostname)       HOSTNAME="$2"; shift 2 ;;
		--rootfs-size)    ROOTFS_SIZE="$2"; shift 2 ;;
		--extra-packages) EXTRA_PACKAGES="$2"; shift 2 ;;
		--mirror)         MIRROR="$2"; shift 2 ;;
		--docker)         USE_DOCKER=1; shift ;;
		-h|--help)        usage; exit 0 ;;
		*) echo "Unknown option: $1" >&2; usage; exit 1 ;;
	esac
done

case "$DISTRO" in
	immortalwrt|openwrt) ;;
	*) echo "ERROR: --distro must be 'immortalwrt' or 'openwrt'" >&2; exit 1 ;;
esac

case "$MODEM_MODE" in
	wan|sms-only|manual) ;;
	*) echo "ERROR: --modem-mode must be 'wan', 'sms-only', or 'manual'" >&2; exit 1 ;;
esac

case "$LAN_IP" in
	192.168.0.*)
		echo "ERROR: --lan-ip $LAN_IP conflicts with ZTE MF833U1 management subnet (192.168.0.1/24)!" >&2
		echo "       Choose another subnet such as 192.168.1.1 or 192.168.2.1." >&2
		exit 1
		;;
esac

# Optional Docker wrapper for macOS / non-x86_64 hosts
if [ "$USE_DOCKER" -eq 1 ]; then
	if ! command -v docker >/dev/null 2>&1; then
		echo "ERROR: docker not found in PATH." >&2
		exit 1
	fi
	DOCKER_ARGS=()
	skip_next=0
	for a in "${ORIG_ARGS[@]}"; do
		if [ "$a" = "--docker" ]; then
			continue
		fi
		DOCKER_ARGS+=("$a")
	done
	echo "=== Running NanoPi R2S ImageBuilder inside Docker (linux/amd64) ==="
	exec docker run --rm --platform linux/amd64 \
		-v "$REPO_DIR:/workspace" \
		-w /workspace \
		ubuntu:24.04 \
		bash -lc '
			set -euo pipefail
			export DEBIAN_FRONTEND=noninteractive
			apt-get update -qq
			apt-get install -y -qq --no-install-recommends \
				ca-certificates curl zstd xz-utils tar gzip bzip2 unzip \
				file gawk gettext git make build-essential python3 rsync \
				libncurses-dev libssl-dev zlib1g-dev swig xsltproc
			bash /workspace/imagebuilder/build-r2s-image.sh "$@"
		' -- "${DOCKER_ARGS[@]}"
fi

if [ "$(uname -s)" != "Linux" ] || [ "$(uname -m)" != "x86_64" ]; then
	echo "ERROR: OpenWrt/ImmortalWrt ImageBuilder binaries require Linux x86_64." >&2
	echo "       On macOS or ARM64 Linux, re-run with --docker:" >&2
	echo "         bash imagebuilder/build-r2s-image.sh --docker" >&2
	exit 1
fi

WORK_DIR="$SCRIPT_DIR/work"
CACHE_DIR="$SCRIPT_DIR/cache"
OUT_DIR="$SCRIPT_DIR/out"
OVERLAY_DIR="$WORK_DIR/files"

mkdir -p "$WORK_DIR" "$CACHE_DIR" "$OUT_DIR"

echo "=== 1. Building local IPK packages (mf833u1-sms + luci-app-mf833u1-sms) ==="
bash "$REPO_DIR/build-ipk.sh"

echo "=== 2. Downloading ${DISTRO} ${VERSION} ImageBuilder (${TARGET}/${SUBTARGET}) ==="
if [ -n "$MIRROR" ]; then
	BASE_URL="${MIRROR%/}"
elif [ "$DISTRO" = "immortalwrt" ]; then
	BASE_URL="https://downloads.immortalwrt.org"
else
	BASE_URL="https://downloads.openwrt.org"
fi

IB_PREFIX="${DISTRO}-imagebuilder-${VERSION}-${TARGET}-${SUBTARGET}.Linux-x86_64"
IB_ARCHIVE=""
for ext in tar.zst tar.xz; do
	cand_name="${IB_PREFIX}.${ext}"
	cand_url="${BASE_URL}/releases/${VERSION}/targets/${TARGET}/${SUBTARGET}/${cand_name}"
	cand_path="${CACHE_DIR}/${cand_name}"
	if [ -f "$cand_path" ]; then
		echo "Using cached archive: $cand_path"
		IB_ARCHIVE="$cand_path"
		break
	fi
	echo "Trying: $cand_url"
	if curl -fL --retry 3 --connect-timeout 15 -o "${cand_path}.part" "$cand_url"; then
		mv "${cand_path}.part" "$cand_path"
		IB_ARCHIVE="$cand_path"
		break
	else
		rm -f "${cand_path}.part"
	fi
done

if [ -z "$IB_ARCHIVE" ]; then
	echo "ERROR: Failed to download ImageBuilder for ${DISTRO} ${VERSION} (${TARGET}/${SUBTARGET})." >&2
	echo "       Verify version exists at ${BASE_URL}/releases/" >&2
	exit 1
fi

IB_DIR="$WORK_DIR/$IB_PREFIX"
rm -rf "$IB_DIR"
echo "Extracting $(basename "$IB_ARCHIVE")..."
case "$IB_ARCHIVE" in
	*.tar.zst)
		if tar --help 2>&1 | grep -q -- '--zstd'; then
			tar --zstd -xf "$IB_ARCHIVE" -C "$WORK_DIR"
		else
			zstd -dc "$IB_ARCHIVE" | tar -xf - -C "$WORK_DIR"
		fi
		;;
	*.tar.xz)
		tar -xJf "$IB_ARCHIVE" -C "$WORK_DIR"
		;;
esac

echo "=== 3. Injecting custom IPKs into ImageBuilder local feed ==="
mkdir -p "$IB_DIR/packages"
cp -f "$REPO_DIR"/dist/mf833u1-sms_*.ipk "$IB_DIR/packages/"
cp -f "$REPO_DIR"/dist/luci-app-mf833u1-sms_*.ipk "$IB_DIR/packages/"

# Allow unsigned local IPKs in packages/ while using opkg-based ImageBuilder (23.05 / 24.10)
if [ -f "$IB_DIR/repositories.conf" ]; then
	sed -i 's/^[[:space:]]*option check_signature/# option check_signature/' "$IB_DIR/repositories.conf"
	if ! grep -q "file:packages" "$IB_DIR/repositories.conf"; then
		echo "src imagebuilder file:packages" >> "$IB_DIR/repositories.conf"
	fi
fi

echo "=== 4. Preparing custom rootfs overlay (LAN=${LAN_IP}, mode=${MODEM_MODE}, host=${HOSTNAME}) ==="
rm -rf "$OVERLAY_DIR"
mkdir -p \
	"$OVERLAY_DIR/etc/hotplug.d/net" \
	"$OVERLAY_DIR/etc/mf833u1-sms" \
	"$OVERLAY_DIR/etc/uci-defaults" \
	"$OVERLAY_DIR/usr/share/mf833u1-sms"

cp -f "$SCRIPT_DIR/files/etc/hotplug.d/net/90-mf833u1-wwan" "$OVERLAY_DIR/etc/hotplug.d/net/90-mf833u1-wwan"
chmod 755 "$OVERLAY_DIR/etc/hotplug.d/net/90-mf833u1-wwan"

cp -f "$REPO_DIR/scripts/setup-r2s-wan.sh" "$OVERLAY_DIR/usr/share/mf833u1-sms/setup-r2s-wan.sh"
chmod 755 "$OVERLAY_DIR/usr/share/mf833u1-sms/setup-r2s-wan.sh"

printf '%s\n' "$MODEM_MODE" > "$OVERLAY_DIR/etc/mf833u1-sms/wwan-mode"

cat > "$OVERLAY_DIR/etc/uci-defaults/99-r2s-mf833u1-init" <<EOF
#!/bin/sh
# First-boot initialization for NanoPi R2S + ZTE MF833U1 custom image

uci set system.@system[0].hostname='${HOSTNAME}'
uci set system.@system[0].zonename='Asia/Shanghai'
uci set system.@system[0].timezone='CST-8'
uci commit system

uci set network.lan.ipaddr='${LAN_IP}'
uci commit network

# If MF833U1 is already plugged in at first boot, configure wwan4g immediately
if [ '${MODEM_MODE}' != 'manual' ] && [ -x /usr/share/mf833u1-sms/setup-r2s-wan.sh ]; then
	/usr/share/mf833u1-sms/setup-r2s-wan.sh '--${MODEM_MODE}' >/dev/null 2>&1 || true
fi

exit 0
EOF
chmod 755 "$OVERLAY_DIR/etc/uci-defaults/99-r2s-mf833u1-init"

echo "=== 5. Assembling NanoPi R2S image ==="
PACKAGES="$(grep -vE '^[[:space:]]*(#|$)' "$SCRIPT_DIR/packages.txt" | tr '\n' ' ')"
if [ -n "$EXTRA_PACKAGES" ]; then
	PACKAGES="${PACKAGES} ${EXTRA_PACKAGES}"
fi

echo "PROFILE:        $PROFILE"
echo "ROOTFS_PARTSIZE: ${ROOTFS_SIZE} MB"
echo "PACKAGES:       $PACKAGES"

make -C "$IB_DIR" image \
	PROFILE="$PROFILE" \
	PACKAGES="$PACKAGES" \
	FILES="$OVERLAY_DIR" \
	ROOTFS_PARTSIZE="$ROOTFS_SIZE"

echo "=== 6. Collecting build artifacts to $OUT_DIR ==="
TARGET_OUT="$IB_DIR/bin/targets/$TARGET/$SUBTARGET"
rm -rf "$OUT_DIR"/*
cp -f "$TARGET_OUT"/*nanopi-r2s* "$OUT_DIR/" 2>/dev/null || true
cp -f "$TARGET_OUT"/sha256sums "$OUT_DIR/" 2>/dev/null || true
cp -f "$REPO_DIR"/dist/*.ipk "$OUT_DIR/"

ls -lh "$OUT_DIR"
echo "=== Build complete! Flash the *squashfs-sysupgrade.img.gz to your NanoPi R2S TF card. ==="
