#!/usr/bin/env python3
"""
ZTE MF833U1 (BD_MF833U1V1.0.0B06 / ZX297520V3) Control & SMS Forwarder
Zero third-party dependencies (Python 3 stdlib only, no sqlite3 required).
Works on OpenWrt (NanoPi R2S, etc.), macOS, and Linux.
"""
import argparse
import base64
import codecs
import datetime
import hashlib
import hmac
import json
import os
import re
import signal
import socket
import struct
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

# OpenWrt python3-light splits out python3-codecs (encodings.idna).
# Register an ASCII fallback for 'idna' so urllib/http.client works out of the box.
try:
    codecs.lookup("idna")
except LookupError:
    def _ascii_idna_fallback(name):
        if name.lower().replace("-", "_") == "idna":
            return codecs.lookup("ascii")
        return None
    codecs.register(_ascii_idna_fallback)

try:
    import ssl  # noqa: F401
    HAS_SSL = True
except Exception:
    HAS_SSL = False


TAG_LABELS = {
    "0": "inbox_read",
    "1": "inbox_unread",
    "2": "sent",
    "3": "send_failed",
    "4": "draft",
}
INBOX_TAGS = {"0", "1"}

_STOP_REQUESTED = False
_WAKE_REQUESTED = False


def _handle_stop(signum, _frame):
    global _STOP_REQUESTED
    _STOP_REQUESTED = True


def _handle_wake(signum, _frame):
    global _WAKE_REQUESTED
    _WAKE_REQUESTED = True


def log_info(msg):
    print(f"[mf833u1-sms] {msg}", flush=True)


def log_warn(msg):
    print(f"[mf833u1-sms] WARN: {msg}", file=sys.stderr, flush=True)


def str_to_bool(val, default=False):
    if isinstance(val, bool):
        return val
    if val is None:
        return default
    s = str(val).strip().lower()
    if s in ("1", "true", "yes", "on", "enabled"):
        return True
    if s in ("0", "false", "no", "off", "disabled", ""):
        return False
    return default


def parse_uci_file(path):
    """Lightweight parser for OpenWrt /etc/config/mf833u1-sms (no uci binary needed)."""
    cfg = {"global": {}, "targets": [], "esim": {}}
    if not path or not os.path.exists(path):
        return cfg

    cur_type = None
    cur_obj = None

    with open(path, "r", encoding="utf-8", errors="replace") as f:
        for raw_line in f:
            line = raw_line.strip()
            if not line or line.startswith("#"):
                continue

            m = re.match(r"^config\s+(\S+)(?:\s+['\"]?([^'\"\s#]+)['\"]?)?", line)
            if m:
                cur_type = m.group(1)
                sec_name = m.group(2) or ""
                if cur_type == "global":
                    cur_obj = cfg["global"]
                elif cur_type == "esim":
                    cur_obj = cfg["esim"]
                elif cur_type == "target":
                    cur_obj = {"name": sec_name or f"target_{len(cfg['targets']) + 1}"}
                    cfg["targets"].append(cur_obj)
                else:
                    cur_obj = None
                continue

            if cur_obj is None:
                continue

            m = re.match(r"^(option|list)\s+(\S+)\s+(.*)$", line)
            if not m:
                continue
            kind, key, val_raw = m.group(1), m.group(2), m.group(3).strip()
            if val_raw and val_raw[0] in ("'", '"'):
                q = val_raw[0]
                end = val_raw.find(q, 1)
                val = val_raw[1:end] if end != -1 else val_raw[1:]
            else:
                val = val_raw.split("#", 1)[0].strip()

            if kind == "list":
                cur_obj.setdefault(key, [])
                if isinstance(cur_obj[key], list):
                    cur_obj[key].append(val)
            else:
                cur_obj[key] = val

    return cfg


def extract_verification_code(text):
    """Best-effort extraction of 4-8 digit OTP/verification code from SMS text."""
    if not text:
        return ""
    patterns = [
        r"(?:验证码|校验码|动态码|确认码|安全码|动态密码|提取码|口令)[^\dA-Za-z]{0,12}(\d{4,8})\b",
        r"(?:verification\s*code|security\s*code|passcode|otp|pin|code)[^\dA-Za-z]{0,12}(\d{4,8})\b",
        r"\b(\d{4,8})\s*(?:为您的|是您的|为本次|是本次)?(?:验证码|校验码|动态码)",
    ]
    for pat in patterns:
        m = re.search(pat, text, flags=re.IGNORECASE)
        if m:
            return m.group(1)
    return ""


class MF833U1Client:
    def __init__(self, host="192.168.0.1", timeout=8):
        self.host = host
        self.base = f"http://{host}"
        self.headers = {"Referer": f"{self.base}/index.html"}
        self.timeout = timeout
        # Explicitly disable HTTP proxy so OpenWrt/R2S proxy rules never hijack 192.168.0.1
        self._opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def get(self, params):
        q = dict(params)
        q.setdefault("isTest", "false")
        url = f"{self.base}/goform/goform_get_cmd_process?" + urllib.parse.urlencode(q)
        req = urllib.request.Request(url, headers=self.headers)
        with self._opener.open(req, timeout=self.timeout) as resp:
            return json.loads(resp.read().decode("utf-8", errors="replace"))

    def post(self, data):
        ver = self.get({"cmd": "wa_inner_version,cr_version,RD", "multi_data": "1"})
        h1 = hashlib.md5((ver.get("wa_inner_version", "") + ver.get("cr_version", "")).encode()).hexdigest()
        ad = hashlib.md5((h1 + ver.get("RD", "")).encode()).hexdigest()
        payload = dict(data)
        payload["isTest"] = "false"
        payload["AD"] = ad
        body = urllib.parse.urlencode(payload).encode()
        req = urllib.request.Request(
            f"{self.base}/goform/goform_set_cmd_process",
            data=body,
            headers={**self.headers, "Content-Type": "application/x-www-form-urlencoded"},
            method="POST",
        )
        with self._opener.open(req, timeout=self.timeout) as resp:
            return json.loads(resp.read().decode("utf-8", errors="replace"))

    def modd_get(self, path="/api/sys", timeout=3):
        try:
            req = urllib.request.Request(f"http://{self.host}:8088{path}")
            with self._opener.open(req, timeout=timeout) as resp:
                raw = resp.read().decode("utf-8", errors="replace").strip()
                if not raw:
                    return None
                try:
                    return json.loads(raw)
                except json.JSONDecodeError:
                    return {"raw": raw}
        except Exception:
            return None

    def modd_sys(self):
        return self.modd_get("/api/sys")

    def modd_ttl(self):
        return self.modd_get("/api/ttl")

    def set_ttl(self, val):
        return self.modd_get(f"/api/ttl?val={int(val)}", timeout=5)

    def set_cdrom(self, step2):
        return self.modd_get(f"/api/cdrom?step2={urllib.parse.quote(str(step2))}", timeout=5)

    def set_usbname(self, name):
        return self.modd_get(f"/api/usbname?name={urllib.parse.quote(str(name))}", timeout=5)

    def modem_reboot(self):
        return self.modd_get("/api/reboot", timeout=4)

    def set_roam(self, enable):
        opt = "on" if str_to_bool(enable, default=False) else "off"
        return self.post({
            "goformId": "SET_CONNECTION_MODE",
            "ConnectionMode": "auto_dial",
            "roam_setting_option": opt,
        })

    @staticmethod
    def decode_ucs2(hex_str):
        if not hex_str:
            return ""
        try:
            return bytes.fromhex(hex_str).decode("utf-16-be")
        except Exception:
            return hex_str

    @staticmethod
    def encode_ucs2(text):
        return text.encode("utf-16-be").hex().upper()

    @staticmethod
    def format_date(raw):
        parts = (raw or "").split(",")
        if len(parts) >= 6:
            return f"20{parts[0]}-{parts[1]}-{parts[2]} {parts[3]}:{parts[4]}:{parts[5]}"
        return raw or ""

    def status(self):
        d = self.get({
            "cmd": (
                "wa_inner_version,hardware_version,model_name,imei,modem_main_state,sim_states,"
                "iccid,msisdn,network_provider,spn_name_data,network_type,domain_stat,signalbar,"
                "lte_rsrp,lte_rsrq,lte_snr,lte_pci,cell_id,wan_active_band,"
                "ppp_status,wan_ipaddr,wan_apn,net_select,roam_setting_option,"
                "total_rx_bytes,total_tx_bytes,sms_unread_num"
            ),
            "multi_data": "1",
        })
        d["spn_decoded"] = self.decode_ucs2(d.get("spn_name_data", ""))
        modd = self.modd_sys()
        if modd:
            d["modd"] = modd
        return d

    def list_sms(self, store="all", limit=30, inbox_only=False):
        stores = [("nv", 1), ("sim", 0)] if store == "all" else [("nv", 1)] if store == "nv" else [("sim", 0)]
        results = []
        for label, mem_store in stores:
            res = self.get({
                "cmd": "sms_data_total",
                "page": 0,
                "data_per_page": limit,
                "mem_store": mem_store,
                "tags": 10,
                "order_by": "order by id desc",
            })
            for m in res.get("messages", []):
                tag = str(m.get("tag", ""))
                if inbox_only and tag not in INBOX_TAGS:
                    continue
                content = self.decode_ucs2(m.get("content", ""))
                results.append({
                    "uid": f"{label}:{m.get('id')}:{m.get('date')}",
                    "store": label,
                    "id": str(m.get("id", "")),
                    "number": m.get("number", ""),
                    "date": self.format_date(m.get("date", "")),
                    "raw_date": m.get("date", ""),
                    "tag": tag,
                    "tag_label": TAG_LABELS.get(tag, tag),
                    "received_all_concat": str(m.get("received_all_concat_sms", "1")),
                    "content": content,
                })
        return results

    def send_sms(self, number, text, wait_result=True, wait_timeout=12.0):
        now = datetime.datetime.now()
        sms_time = now.strftime("%y;%m;%d;%H;%M;%S;+8")
        is_ascii = all((0x20 <= ord(ch) <= 0x7E) or ch in ("\r", "\n") for ch in text)
        resp = self.post({
            "goformId": "SEND_SMS",
            "notCallback": "true",
            "Number": number,
            "sms_time": sms_time,
            "MessageBody": self.encode_ucs2(text),
            "ID": "-1",
            "encode_type": "GSM7_default" if is_ascii else "UNICODE",
        })
        if str((resp or {}).get("result", "")).lower() != "success" or not wait_result:
            return resp

        # Poll ZTE's async SMS command status (sms_cmd=4): "3" = sent, "2" = failed
        deadline = time.monotonic() + max(2.0, float(wait_timeout))
        last_status = ""
        time.sleep(0.6)
        while time.monotonic() < deadline:
            try:
                st = self.get({"cmd": "sms_cmd_status_info", "sms_cmd": "4"})
                last_status = str((st or {}).get("sms_cmd_status_result", "")).strip()
            except Exception:
                last_status = ""
            if last_status == "3":
                return {"result": "success", "sms_cmd_status_result": "3"}
            if last_status == "2":
                dom = ""
                try:
                    info = self.get({"cmd": "domain_stat,network_type", "multi_data": "1"})
                    dom = str((info or {}).get("domain_stat", "")).strip().upper()
                except Exception:
                    pass
                if dom == "PS_ONLY":
                    err = "短信发送失败：当前网络仅附着纯数据域 (PS_ONLY)，无 CS / SGs 短信通道（MF833U1 不支持 VoLTE 短信，请尝试切「仅 3G」或更换支持 CS/SGs 的卡）"
                else:
                    err = "短信发送失败（基带返回失败状态），请检查信号、欠费/短信权限或短信中心设置"
                return {"result": "failure", "sms_cmd_status_result": "2", "domain_stat": dom, "error": err}
            time.sleep(0.6)

        return {"result": "success", "sms_cmd_status_result": last_status or "pending", "pending": True}

    def delete_sms(self, msg_id):
        return self.post({
            "goformId": "DELETE_SMS",
            "msg_id": f"{msg_id};",
            "notCallback": "true",
        })

    def set_net_mode(self, mode):
        mapping = {"auto": "NETWORK_auto", "lte": "Only_LTE", "3g": "Only_WCDMA"}
        pref = mapping.get(mode, mode)
        # ZTE MF833U1 ignores SET_BEARER_PREFERENCE while PPP is actively connected;
        # disconnect first, apply preference, then trigger reconnect.
        try:
            st = self.get({"cmd": "ppp_status"})
            was_connected = "connected" in str((st or {}).get("ppp_status", "")).lower() and "disconnected" not in str((st or {}).get("ppp_status", "")).lower()
        except Exception:
            was_connected = False
        if was_connected:
            try:
                self.post({"goformId": "DISCONNECT_NETWORK", "notCallback": "true"})
                time.sleep(1.5)
            except Exception:
                pass
        res = self.post({"goformId": "SET_BEARER_PREFERENCE", "BearerPreference": pref})
        if was_connected:
            try:
                time.sleep(1.0)
                self.post({"goformId": "CONNECT_NETWORK", "notCallback": "true"})
            except Exception:
                pass
        return res


def _ubus_iface_status(name):
    try:
        proc = subprocess.run(
            ["ubus", "call", f"network.interface.{name}", "status"],
            capture_output=True,
            text=True,
            timeout=3,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            return json.loads(proc.stdout)
    except Exception:
        pass
    return {}


def _dev_ipv4(dev):
    if not dev:
        return ""
    try:
        proc = subprocess.run(
            ["ip", "-4", "-o", "addr", "show", "dev", dev],
            capture_output=True,
            text=True,
            timeout=3,
        )
        m = re.search(r"\binet\s+(\d+\.\d+\.\d+\.\d+)/(\d+)", proc.stdout or "")
        if m:
            return m.group(1)
    except Exception:
        pass
    return ""


def _detect_wwan4g_info(modem_host="192.168.0.1"):
    st = _ubus_iface_status("wwan4g")
    if st.get("up"):
        dev = st.get("l3_device") or st.get("device") or ""
        addrs = st.get("ipv4-address") or []
        ip = addrs[0].get("address") if addrs and isinstance(addrs[0], dict) else _dev_ipv4(dev)
        gw = ""
        for rt in st.get("route") or []:
            if isinstance(rt, dict) and rt.get("target") == "0.0.0.0" and rt.get("nexthop"):
                gw = rt["nexthop"]
                break
        if not gw:
            gw = modem_host or "192.168.0.1"
        dns = [d for d in (st.get("dns-server") or []) if isinstance(d, str) and "." in d]
        if gw and gw not in dns:
            dns.append(gw)
        if dev and ip:
            return {"dev": dev, "ip": ip, "gw": gw, "dns": dns}

    # Fallback: scan sysfs for ZTE 19d2 USB NIC
    sys_net = "/sys/class/net"
    if os.path.isdir(sys_net):
        for name in sorted(os.listdir(sys_net)):
            dev_dir = os.path.join(sys_net, name, "device")
            if not os.path.isdir(dev_dir):
                continue
            for rel in ("..", "../.."):
                vid_path = os.path.join(dev_dir, rel, "idVendor")
                if os.path.isfile(vid_path):
                    try:
                        if open(vid_path, "r", encoding="utf-8").read().strip().lower() == "19d2":
                            ip = _dev_ipv4(name)
                            if ip:
                                gw = modem_host or "192.168.0.1"
                                return {"dev": name, "ip": ip, "gw": gw, "dns": [gw]}
                    except Exception:
                        pass
    return None


def _detect_wired_wan_info(wwan_dev=""):
    st = _ubus_iface_status("wan")
    if st.get("up"):
        dev = st.get("l3_device") or st.get("device") or ""
        if dev and dev != wwan_dev:
            addrs = st.get("ipv4-address") or []
            ip = addrs[0].get("address") if addrs and isinstance(addrs[0], dict) else _dev_ipv4(dev)
            gw = ""
            for rt in st.get("route") or []:
                if isinstance(rt, dict) and rt.get("target") == "0.0.0.0" and rt.get("nexthop"):
                    gw = rt["nexthop"]
                    break
            dns = [d for d in (st.get("dns-server") or []) if isinstance(d, str) and "." in d]
            if ip:
                return {"dev": dev, "ip": ip, "gw": gw, "dns": dns}

    # Fallback: any default route in main table that is not wwan4g
    try:
        proc = subprocess.run(["ip", "-4", "route", "show", "default"], capture_output=True, text=True, timeout=3)
        for line in (proc.stdout or "").splitlines():
            m_dev = re.search(r"\bdev\s+(\S+)", line)
            if not m_dev:
                continue
            dev = m_dev.group(1)
            if wwan_dev and dev == wwan_dev:
                continue
            m_gw = re.search(r"\bvia\s+(\d+\.\d+\.\d+\.\d+)", line)
            m_src = re.search(r"\bsrc\s+(\d+\.\d+\.\d+\.\d+)", line)
            ip = m_src.group(1) if m_src else _dev_ipv4(dev)
            if ip:
                return {"dev": dev, "ip": ip, "gw": m_gw.group(1) if m_gw else "", "dns": []}
    except Exception:
        pass
    return None


def _ensure_policy_table(table_id, prio, dev, ip, gw):
    """Ensure source-based policy route exists for `ip` so `--interface <ip>` works even in --sms-only mode."""
    if not dev or not ip:
        return
    try:
        if gw:
            cmd = ["ip", "route", "replace", "default", "via", gw, "dev", dev, "src", ip, "table", str(table_id)]
            p = subprocess.run(cmd, capture_output=True, text=True, timeout=3)
            if p.returncode != 0:
                subprocess.run(
                    ["ip", "route", "replace", "default", "via", gw, "dev", dev, "onlink", "table", str(table_id)],
                    capture_output=True,
                    text=True,
                    timeout=3,
                )
        else:
            subprocess.run(
                ["ip", "route", "replace", "default", "dev", dev, "table", str(table_id)],
                capture_output=True,
                text=True,
                timeout=3,
            )

        rules = subprocess.run(["ip", "rule", "show"], capture_output=True, text=True, timeout=3).stdout or ""
        want_pat = re.compile(rf"^\s*{prio}:\s+from\s+{re.escape(ip)}\s+lookup\s+{table_id}\b", re.M)
        if not want_pat.search(rules):
            subprocess.run(["ip", "rule", "del", "pref", str(prio)], capture_output=True, timeout=3)
            subprocess.run(
                ["ip", "rule", "add", "pref", str(prio), "from", f"{ip}/32", "lookup", str(table_id)],
                capture_output=True,
                timeout=3,
            )
    except Exception as e:
        log_warn(f"Policy route setup for {dev} (table {table_id}) warning: {e}")


def _dns_query_a(hostname, dns_server, bind_ip="", timeout=3.0):
    """Minimal pure-Python UDP DNS A-record query (zero external dependencies)."""
    if not hostname:
        return ""
    try:
        socket.inet_aton(hostname)
        return hostname
    except OSError:
        pass

    txid = (int(time.time() * 1000) ^ os.getpid()) & 0xFFFF
    qname = b"".join(bytes([len(p)]) + p.encode("ascii") for p in hostname.strip(".").split(".") if p) + b"\x00"
    pkt = struct.pack("!HHHHHH", txid, 0x0100, 1, 0, 0, 0) + qname + struct.pack("!HH", 1, 1)

    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.settimeout(timeout)
        if bind_ip:
            try:
                sock.bind((bind_ip, 0))
            except OSError:
                pass
        sock.sendto(pkt, (dns_server, 53))
        resp, _ = sock.recvfrom(2048)
    finally:
        sock.close()

    if len(resp) < 12 or struct.unpack("!H", resp[:2])[0] != txid:
        return ""
    qdcount, ancount = struct.unpack("!HH", resp[4:8])
    off = 12

    def _skip_name(buf, pos):
        jumps = 0
        while pos < len(buf) and jumps < 16:
            ln = buf[pos]
            if ln == 0:
                return pos + 1
            if (ln & 0xC0) == 0xC0:
                return pos + 2
            pos += 1 + ln
            jumps += 1
        return pos

    for _ in range(qdcount):
        off = _skip_name(resp, off) + 4

    for _ in range(ancount):
        if off >= len(resp):
            break
        off = _skip_name(resp, off)
        if off + 10 > len(resp):
            break
        rtype, rclass, _ttl, rdlen = struct.unpack("!HHIH", resp[off : off + 10])
        off += 10
        if off + rdlen > len(resp):
            break
        if rtype == 1 and rclass == 1 and rdlen == 4:
            return socket.inet_ntoa(resp[off : off + 4])
        off += rdlen
    return ""


def _resolve_via_uplink(hostname, uplink):
    if not hostname:
        return ""
    try:
        socket.inet_aton(hostname)
        return hostname
    except OSError:
        pass
    servers = list(uplink.get("dns") or [])
    for pub in ("223.5.5.5", "119.29.29.29", "1.1.1.1"):
        if pub not in servers:
            servers.append(pub)
    bind_ip = uplink.get("ip") or ""
    for srv in servers:
        try:
            # Querying modem's own local DNS (gw) doesn't need policy-bound source,
            # while public DNS servers must bind to uplink ip so they exit via the policy table.
            use_bind = "" if srv == uplink.get("gw") else bind_ip
            ip = _dns_query_a(hostname, srv, bind_ip=use_bind, timeout=2.5)
            if ip:
                return ip
        except Exception:
            continue
    return ""


def _is_loopback_proxy(proxy):
    if not proxy:
        return False
    try:
        host = (urllib.parse.urlsplit(proxy).hostname or "").lower()
        return host in ("127.0.0.1", "localhost", "::1")
    except Exception:
        return False


def _curl_request(url, method="POST", headers=None, body_bytes=None, timeout=12, proxy="", interface="", resolve_entry=""):
    cmd = ["curl", "-sS", "-m", str(timeout), "-X", method, "-w", "\n%{http_code}"]
    if interface:
        cmd += ["--interface", interface]
    if resolve_entry:
        cmd += ["--resolve", resolve_entry]
    if proxy:
        cmd += ["-x", proxy]
    for k, v in (headers or {}).items():
        cmd += ["-H", f"{k}: {v}"]
    if body_bytes is not None:
        cmd += ["--data-binary", "@-"]
    cmd.append(url)
    proc = subprocess.run(cmd, input=body_bytes, capture_output=True)
    if proc.returncode != 0:
        raise RuntimeError(f"curl failed ({proc.returncode}): {proc.stderr.decode('utf-8', errors='replace').strip()}")
    out = proc.stdout.decode("utf-8", errors="replace")
    body_str, _, code_str = out.rpartition("\n")
    status = int(code_str.strip()) if code_str.strip().isdigit() else 0
    if status < 200 or status >= 300:
        raise RuntimeError(f"HTTP {status}: {body_str[:300]}")
    return status, body_str


def _http_via_uplink(url, method, headers, body_bytes, timeout, proxy, uplink, table_id, prio):
    _ensure_policy_table(table_id, prio, uplink["dev"], uplink["ip"], uplink.get("gw") or "")
    eff_proxy = "" if _is_loopback_proxy(proxy) else proxy
    resolve_entry = ""
    if not eff_proxy:
        parsed = urllib.parse.urlsplit(url)
        host = parsed.hostname or ""
        port = parsed.port or (443 if parsed.scheme.lower() == "https" else 80)
        resolved = _resolve_via_uplink(host, uplink)
        if resolved and resolved != host:
            resolve_entry = f"{host}:{port}:{resolved}"
    return _curl_request(
        url,
        method=method,
        headers=headers,
        body_bytes=body_bytes,
        timeout=timeout,
        proxy=eff_proxy,
        interface=uplink["ip"],
        resolve_entry=resolve_entry,
    )


def http_request(url, method="POST", headers=None, body_bytes=None, timeout=12, proxy="", route="auto", modem_host="192.168.0.1"):
    """HTTP(S) request supporting system default route, wired WAN only, 4G wwan4g only, or WAN->4G failover."""
    headers = dict(headers or {})
    route = (route or "auto").strip().lower()

    if route == "wwan4g":
        wwan = _detect_wwan4g_info(modem_host)
        if not wwan:
            raise RuntimeError("4G 流量卡接口 (wwan4g) 未就绪，无法通过 4G 推送")
        st, body = _http_via_uplink(url, method, headers, body_bytes, timeout, proxy, wwan, table_id=183, prio=18300)
        return st, body, f"经 4G 流量卡 ({wwan['dev']})"

    if route == "wan":
        wwan = _detect_wwan4g_info(modem_host)
        wan = _detect_wired_wan_info(wwan["dev"] if wwan else "")
        if not wan:
            raise RuntimeError("有线宽带 (WAN) 未联网，已阻止通过 4G 流量卡推送")
        if _is_loopback_proxy(proxy):
            # When using local loopback proxy, allow normal request only because wired WAN is verified up
            st, body = _http_default(url, method, headers, body_bytes, timeout, proxy)
        else:
            st, body = _http_via_uplink(url, method, headers, body_bytes, timeout, proxy, wan, table_id=184, prio=18400)
        return st, body, f"经有线宽带 ({wan['dev']})"

    if route == "wan_fallback_4g":
        wwan = _detect_wwan4g_info(modem_host)
        wan = _detect_wired_wan_info(wwan["dev"] if wwan else "")
        wan_err = ""
        if wan:
            try:
                if _is_loopback_proxy(proxy):
                    st, body = _http_default(url, method, headers, body_bytes, timeout, proxy)
                else:
                    st, body = _http_via_uplink(url, method, headers, body_bytes, timeout, proxy, wan, table_id=184, prio=18400)
                return st, body, f"经有线宽带 ({wan['dev']})"
            except Exception as e:
                wan_err = str(e)
                log_warn(f"Wired WAN ({wan['dev']}) push failed, falling back to 4G wwan4g: {wan_err}")
        else:
            wan_err = "有线宽带未联网"

        if not wwan:
            raise RuntimeError(f"宽带失败 ({wan_err})，且 4G 流量卡接口 (wwan4g) 未就绪")
        try:
            st, body = _http_via_uplink(url, method, headers, body_bytes, timeout, proxy, wwan, table_id=183, prio=18300)
            return st, body, f"宽带不可用，已自动经 4G 流量卡 ({wwan['dev']}) 送达"
        except Exception as e4:
            raise RuntimeError(f"宽带失败 ({wan_err})；4G 兜底失败 ({e4})") from e4

    st, body = _http_default(url, method, headers, body_bytes, timeout, proxy)
    return st, body, ""


def _http_default(url, method="POST", headers=None, body_bytes=None, timeout=12, proxy=""):
    """Default system-route HTTP(S) request using stdlib urllib, falling back to curl for socks or missing SSL."""
    headers = dict(headers or {})
    use_curl = bool(
        (proxy and proxy.lower().startswith("socks"))
        or (url.lower().startswith("https://") and not HAS_SSL)
    )

    if use_curl:
        return _curl_request(url, method=method, headers=headers, body_bytes=body_bytes, timeout=timeout, proxy=proxy)

    if proxy:
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({"http": proxy, "https": proxy}))
    else:
        opener = urllib.request.build_opener()

    req = urllib.request.Request(url, data=body_bytes, headers=headers, method=method)
    try:
        with opener.open(req, timeout=timeout) as resp:
            return resp.status, resp.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as e:
        err_body = e.read().decode("utf-8", errors="replace") if e.fp else ""
        raise RuntimeError(f"HTTP {e.code}: {err_body[:300]}") from e


def _build_message_parts(msg, device_name="MF833U1", include_meta=True, do_extract_code=True):
    code = extract_verification_code(msg.get("content", "")) if do_extract_code else ""
    sender = msg.get("number") or "Unknown"
    prefix = f"[{device_name}]"
    title = f"{prefix} 验证码 {code} ({sender})" if code else f"{prefix} 短信 · {sender}"

    if include_meta:
        lines = [
            f"发件人: {sender}",
            f"时间: {msg.get('date', '')}",
            f"存储: {msg.get('store', '')}",
        ]
        if code:
            lines.append(f"验证码: {code}")
        lines.append("内容:")
        lines.append(msg.get("content", ""))
        body = "\n".join(lines)
    else:
        body = msg.get("content", "")

    return title, body, code


def _normalize_phone(number):
    s = re.sub(r"[\s\-()]+", "", str(number or "").strip())
    if s.startswith("+86"):
        return s[3:]
    if s.startswith("0086"):
        return s[4:]
    return s


def _parse_phone_list(raw):
    parts = [p.strip() for p in re.split(r"[,;，\s]+", str(raw or "").strip()) if p.strip()]
    valid = []
    for p in parts:
        if not re.match(r"^\+?[0-9]{3,20}$", p):
            raise ValueError(f"目标手机号格式无效: '{p}'（应为 3~20 位数字，可带 +）")
        if p not in valid:
            valid.append(p)
    return valid


def push_target(
    target,
    msg,
    device_name="MF833U1",
    include_meta=True,
    do_extract_code=True,
    dry_run=False,
    client=None,
    default_route="auto",
    modem_host="192.168.0.1",
):
    wtype = (target.get("type") or "generic").strip().lower()
    tname = target.get("name") or wtype
    proxy = (target.get("proxy") or "").strip()
    timeout = int(target.get("timeout") or 12)
    route = (target.get("route") or "").strip() or (default_route or "auto").strip()
    title, body_text, code = _build_message_parts(msg, device_name, include_meta, do_extract_code)

    if dry_run:
        log_info(f"[DRY-RUN -> {tname} ({wtype}, route={route})] {title}\n{body_text}\n---")
        return "dry-run"

    if wtype == "sms":
        phones = _parse_phone_list(target.get("phone") or target.get("number") or "")
        if not phones:
            raise ValueError(f"target '{tname}': 未填写目标手机号")

        is_test = str(msg.get("uid") or "").startswith("test:")
        sender = str(msg.get("number") or "").strip()
        raw_content = str(msg.get("content") or "")
        prefix = f"[{device_name}]"

        if not is_test and raw_content.lstrip().startswith(prefix):
            log_info(f"Skip SMS loop for '{tname}': message already carries prefix '{prefix}'")
            return "跳过转发（防短信循环：内容含本机转发前缀）"

        dests = phones
        if not is_test and sender:
            norm_sender = _normalize_phone(sender)
            dests = [p for p in phones if _normalize_phone(p) != norm_sender]
            if not dests:
                log_info(f"Skip SMS loop for '{tname}': sender {sender} matches target phone")
                return "跳过转发（防短信循环：收件人与发件人相同）"

        tpl = (target.get("sms_template") or "compact").strip().lower()
        if tpl == "full":
            sms_text = f"{title}\n{body_text}"
        else:
            compact_body = re.sub(r"\s+", " ", raw_content).strip()
            if code:
                sms_text = f"{prefix} 码:{code} 来自:{sender or '未知'} {compact_body}"
            else:
                sms_text = f"{prefix} 来自:{sender or '未知'} {compact_body}"

        cli = client or MF833U1Client(host=modem_host or "192.168.0.1", timeout=max(8, timeout))
        sent_to = []
        for dest in dests:
            resp = cli.send_sms(dest, sms_text)
            rval = str((resp or {}).get("result", "")).lower()
            if rval and rval not in ("success", "0", "ok", "true"):
                err_msg = (resp or {}).get("error") or f"短信发送至 {dest} 失败: 棒子返回 {resp}"
                raise RuntimeError(err_msg)
            sent_to.append(dest)
        return f"已通过棒子提交短信至 {', '.join(sent_to)}"

    if wtype == "feishu":
        url = (target.get("url") or "").strip()
        if not url:
            raise ValueError(f"target '{tname}': missing feishu url")
        payload = {"msg_type": "text", "content": {"text": f"{title}\n{body_text}"}}
        secret = (target.get("secret") or "").strip()
        if secret:
            ts = str(int(time.time()))
            string_to_sign = f"{ts}\n{secret}"
            sign = base64.b64encode(
                hmac.new(string_to_sign.encode("utf-8"), digestmod=hashlib.sha256).digest()
            ).decode("utf-8")
            payload["timestamp"] = ts
            payload["sign"] = sign
        _, resp_txt, route_note = http_request(
            url,
            method="POST",
            headers={"Content-Type": "application/json"},
            body_bytes=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            timeout=timeout,
            proxy=proxy,
            route=route,
            modem_host=modem_host,
        )
        try:
            rj = json.loads(resp_txt)
            if rj.get("code", 0) != 0 or rj.get("StatusCode", 0) != 0:
                raise RuntimeError(f"Feishu API error: {resp_txt[:300]}")
        except json.JSONDecodeError:
            pass
        return route_note

    elif wtype == "dingtalk":
        url = (target.get("url") or "").strip()
        if not url:
            raise ValueError(f"target '{tname}': missing dingtalk url")
        secret = (target.get("secret") or "").strip()
        if secret:
            ts_ms = str(int(time.time() * 1000))
            string_to_sign = f"{ts_ms}\n{secret}"
            sign = urllib.parse.quote_plus(
                base64.b64encode(
                    hmac.new(secret.encode("utf-8"), string_to_sign.encode("utf-8"), digestmod=hashlib.sha256).digest()
                )
            )
            sep = "&" if "?" in url else "?"
            url = f"{url}{sep}timestamp={ts_ms}&sign={sign}"
        payload = {"msgtype": "text", "text": {"content": f"{title}\n{body_text}"}}
        _, resp_txt, route_note = http_request(
            url,
            method="POST",
            headers={"Content-Type": "application/json"},
            body_bytes=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            timeout=timeout,
            proxy=proxy,
            route=route,
            modem_host=modem_host,
        )
        try:
            rj = json.loads(resp_txt)
            if rj.get("errcode", 0) != 0:
                raise RuntimeError(f"DingTalk API error: {resp_txt[:300]}")
        except json.JSONDecodeError:
            pass
        return route_note

    elif wtype == "telegram":
        bot_token = (target.get("bot_token") or "").strip()
        chat_id = (target.get("chat_id") or "").strip()
        api_base = (target.get("api_base") or "https://api.telegram.org").rstrip("/")
        url = (target.get("url") or "").strip()

        if bot_token and chat_id:
            endpoint = f"{api_base}/bot{bot_token}/sendMessage"
            payload = {
                "chat_id": chat_id,
                "text": f"{title}\n{body_text}",
                "disable_web_page_preview": True,
            }
            _, resp_txt, route_note = http_request(
                endpoint,
                method="POST",
                headers={"Content-Type": "application/json"},
                body_bytes=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
                timeout=timeout,
                proxy=proxy,
                route=route,
                modem_host=modem_host,
            )
        elif url:
            parsed = urllib.parse.urlsplit(url)
            qs = dict(urllib.parse.parse_qsl(parsed.query))
            endpoint = urllib.parse.urlunsplit((parsed.scheme, parsed.netloc, parsed.path, "", ""))
            payload = {
                "text": f"{title}\n{body_text}",
                "disable_web_page_preview": True,
            }
            if "chat_id" in qs:
                payload["chat_id"] = qs["chat_id"]
            _, resp_txt, route_note = http_request(
                endpoint,
                method="POST",
                headers={"Content-Type": "application/json"},
                body_bytes=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
                timeout=timeout,
                proxy=proxy,
                route=route,
                modem_host=modem_host,
            )
        else:
            raise ValueError(f"target '{tname}': require bot_token+chat_id or url")

        try:
            rj = json.loads(resp_txt)
            if rj.get("ok") is False:
                raise RuntimeError(f"Telegram API error: {resp_txt[:300]}")
        except json.JSONDecodeError:
            pass
        return route_note

    elif wtype == "bark":
        url = (target.get("url") or "").strip()
        if not url:
            server = (target.get("server") or "https://api.day.app").rstrip("/")
            key = (target.get("key") or "").strip().strip("/")
            if not key:
                raise ValueError(f"target '{tname}': missing bark key or url")
            url = f"{server}/{key}"
        payload = {
            "title": title,
            "body": body_text,
            "group": (target.get("group") or device_name).strip(),
        }
        if target.get("level"):
            payload["level"] = str(target["level"]).strip()
        if target.get("sound"):
            payload["sound"] = str(target["sound"]).strip()
        if target.get("icon"):
            payload["icon"] = str(target["icon"]).strip()
        if code:
            payload["copy"] = code
            if str_to_bool(target.get("auto_copy"), default=True):
                payload["autoCopy"] = "1"
        _, resp_txt, route_note = http_request(
            url,
            method="POST",
            headers={"Content-Type": "application/json"},
            body_bytes=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            timeout=timeout,
            proxy=proxy,
            route=route,
            modem_host=modem_host,
        )
        try:
            rj = json.loads(resp_txt)
            if rj.get("code", 200) != 200:
                raise RuntimeError(f"Bark API error: {resp_txt[:300]}")
        except json.JSONDecodeError:
            pass
        return route_note

    else:
        url = (target.get("url") or "").strip()
        if not url:
            raise ValueError(f"target '{tname}': missing webhook url")
        headers = {"Content-Type": "application/json"}
        if target.get("bearer_token"):
            headers["Authorization"] = f"Bearer {target['bearer_token']}"
        payload = dict(msg)
        payload["device"] = device_name
        payload["title"] = title
        payload["code"] = code
        _, _, route_note = http_request(
            url,
            method="POST",
            headers=headers,
            body_bytes=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            timeout=timeout,
            proxy=proxy,
            route=route,
            modem_host=modem_host,
        )
        return route_note


class SeenStore:
    """Atomic JSON state file (zero sqlite3 dependency, flash-friendly on OpenWrt)."""

    def __init__(self, path, max_entries=2000):
        self.path = path
        self.max_entries = max_entries
        self.initialized = False
        self.entries = {}
        self._load()

    def _load(self):
        if not self.path or not os.path.exists(self.path):
            return
        try:
            with open(self.path, "r", encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, dict) and isinstance(data.get("entries"), dict):
                self.initialized = bool(data.get("initialized", True))
                self.entries = data["entries"]
        except Exception as e:
            log_warn(f"Failed to read state file {self.path}: {e}; starting fresh")

    def save(self):
        if not self.path:
            return
        parent = os.path.dirname(os.path.abspath(self.path))
        if parent and not os.path.exists(parent):
            os.makedirs(parent, exist_ok=True)
        if len(self.entries) > self.max_entries:
            items = sorted(self.entries.items(), key=lambda kv: kv[1].get("ts", 0), reverse=True)
            self.entries = dict(items[: self.max_entries])
        tmp = f"{self.path}.tmp.{os.getpid()}"
        payload = {"initialized": self.initialized, "entries": self.entries}
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False, indent=2)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, self.path)

    def delivered_targets(self, uid):
        ent = self.entries.get(uid)
        if not ent:
            return set()
        return set(ent.get("targets", []))

    def mark_delivered(self, uid, target_names):
        ent = self.entries.get(uid) or {"ts": int(time.time()), "targets": []}
        merged = sorted(set(ent.get("targets", [])) | set(target_names))
        ent["targets"] = merged
        ent["ts"] = int(time.time())
        self.entries[uid] = ent


def sleep_interruptible(seconds):
    global _WAKE_REQUESTED
    end = time.monotonic() + max(1, seconds)
    while time.monotonic() < end:
        if _STOP_REQUESTED:
            return
        if _WAKE_REQUESTED:
            _WAKE_REQUESTED = False
            log_info("Wake signal received, polling immediately")
            return
        time.sleep(min(0.5, max(0.05, end - time.monotonic())))


def resolve_forward_config(args, uci_cfg):
    g = uci_cfg.get("global", {}) if uci_cfg else {}
    host = args.host or g.get("host") or "192.168.0.1"
    timeout = int(args.timeout if args.timeout is not None else (g.get("timeout") or 8))
    device_name = args.device_name or g.get("device_name") or "MF833U1"
    store = args.store or g.get("store") or "all"
    interval = int(args.interval if args.interval is not None else (g.get("interval") or 10))
    state_file = args.state_file or args.db or g.get("state_file") or "mf833u1_sms_seen.json"
    inbox_only = not args.include_sent if args.include_sent else str_to_bool(g.get("inbox_only"), default=True)
    skip_existing = args.skip_existing if args.skip_existing is not None else str_to_bool(g.get("skip_existing"), default=True)
    auto_delete = args.auto_delete if args.auto_delete is not None else str_to_bool(g.get("auto_delete"), default=False)
    include_meta = str_to_bool(g.get("include_meta"), default=True)
    do_extract_code = str_to_bool(g.get("extract_code"), default=True)
    concat_wait = int(g.get("concat_wait") or 30)
    push_route = (g.get("push_route") or "auto").strip().lower()

    targets = []
    if args.webhook_url:
        targets.append({
            "name": args.webhook_type or "cli",
            "type": args.webhook_type or "feishu",
            "url": args.webhook_url,
            "secret": args.webhook_secret or "",
            "proxy": args.proxy or "",
            "enabled": "1",
        })
    elif uci_cfg:
        for t in uci_cfg.get("targets", []):
            if str_to_bool(t.get("enabled"), default=False):
                targets.append(t)

    return {
        "host": host,
        "timeout": timeout,
        "device_name": device_name,
        "store": store,
        "interval": max(2, interval),
        "state_file": state_file,
        "inbox_only": inbox_only,
        "skip_existing": skip_existing,
        "auto_delete": auto_delete,
        "include_meta": include_meta,
        "extract_code": do_extract_code,
        "concat_wait": concat_wait,
        "push_route": push_route,
        "targets": targets,
    }


def run_forwarder(cfg, dry_run=False, once=False, force_skip_existing=False):
    signal.signal(signal.SIGTERM, _handle_stop)
    signal.signal(signal.SIGINT, _handle_stop)
    if hasattr(signal, "SIGUSR1"):
        signal.signal(signal.SIGUSR1, _handle_wake)

    client = MF833U1Client(host=cfg["host"], timeout=cfg["timeout"])
    seen = SeenStore(cfg["state_file"])
    targets = cfg["targets"]
    target_names = [t.get("name") or t.get("type") for t in targets]

    if not dry_run and not targets:
        raise SystemExit("No enabled targets configured. Enable at least one target in /etc/config/mf833u1-sms or pass --webhook-url.")

    log_info(
        f"Started: host={cfg['host']} interval={cfg['interval']}s store={cfg['store']} "
        f"inbox_only={cfg['inbox_only']} auto_delete={cfg['auto_delete']} "
        f"route={cfg.get('push_route', 'auto')} targets={target_names or ['dry-run']} state={cfg['state_file']}"
    )

    concat_first_seen = {}
    last_err_msg = None
    last_err_ts = 0.0
    modem_offline = False

    while not _STOP_REQUESTED:
        try:
            msgs = client.list_sms(store=cfg["store"], limit=30, inbox_only=cfg["inbox_only"])
            if modem_offline:
                log_info(f"Modem {cfg['host']} is back online")
                modem_offline = False
                last_err_msg = None

            dirty = False
            skip_this_round = (not seen.initialized and cfg["skip_existing"]) or force_skip_existing

            if skip_this_round:
                for m in msgs:
                    seen.mark_delivered(m["uid"], target_names or ["init"])
                seen.initialized = True
                seen.save()
                log_info(f"Baseline initialized: marked {len(msgs)} existing SMS as seen")
                force_skip_existing = False
            else:
                if not seen.initialized:
                    seen.initialized = True
                    dirty = True

                now_mono = time.monotonic()
                for m in reversed(msgs):
                    uid = m["uid"]
                    # Wait briefly if a concatenated long SMS is still arriving
                    if m.get("received_all_concat") == "0":
                        first_t = concat_first_seen.setdefault(uid, now_mono)
                        if now_mono - first_t < cfg["concat_wait"]:
                            continue
                    else:
                        concat_first_seen.pop(uid, None)

                    already = seen.delivered_targets(uid)
                    if dry_run and not targets:
                        if "dry-run" not in already:
                            push_target(
                                {"name": "dry-run", "type": "generic"},
                                m,
                                device_name=cfg["device_name"],
                                include_meta=cfg["include_meta"],
                                do_extract_code=cfg["extract_code"],
                                dry_run=True,
                            )
                            seen.mark_delivered(uid, ["dry-run"])
                            dirty = True
                        continue

                    pending = [t for t in targets if (t.get("name") or t.get("type")) not in already]
                    if not pending:
                        continue

                    succeeded = []
                    for t in pending:
                        tname = t.get("name") or t.get("type")
                        try:
                            detail = push_target(
                                t,
                                m,
                                device_name=cfg["device_name"],
                                include_meta=cfg["include_meta"],
                                do_extract_code=cfg["extract_code"],
                                dry_run=dry_run,
                                client=client,
                                default_route=cfg.get("push_route", "auto"),
                                modem_host=cfg["host"],
                            )
                            succeeded.append(tname)
                            extra = f" ({detail})" if detail else ""
                            log_info(f"Forwarded SMS {uid} from {m.get('number')} -> {tname}{extra}")
                        except Exception as pe:
                            log_warn(f"Push to '{tname}' failed for {uid}: {pe}")

                    if succeeded:
                        seen.mark_delivered(uid, succeeded)
                        dirty = True

                    # Auto-delete only after ALL enabled targets succeed (and never during dry-run)
                    if cfg["auto_delete"] and not dry_run:
                        if set(target_names).issubset(seen.delivered_targets(uid)) and m.get("id"):
                            try:
                                client.delete_sms(m["id"])
                                log_info(f"Auto-deleted SMS id={m['id']} ({uid})")
                            except Exception as de:
                                log_warn(f"Auto-delete failed for id={m['id']}: {de}")

                if dirty:
                    seen.save()

        except Exception as e:
            err_s = str(e)
            now_mono = time.monotonic()
            modem_offline = True
            if err_s != last_err_msg or (now_mono - last_err_ts) >= 60:
                log_warn(f"Poll error ({cfg['host']}): {err_s}")
                last_err_msg = err_s
                last_err_ts = now_mono

        if once or _STOP_REQUESTED:
            break
        sleep_interruptible(cfg["interval"])

    log_info("Stopped cleanly")


def run_test_push(cfg, target_filter=None, dry_run=False):
    targets = cfg["targets"]
    if target_filter:
        targets = [t for t in targets if (t.get("name") or t.get("type")) == target_filter]
    if not targets:
        raise SystemExit("No matching enabled targets found to test.")

    sample = {
        "uid": f"test:{int(time.time())}",
        "store": "nv",
        "id": "0",
        "number": "10086",
        "date": datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "tag": "1",
        "content": "【MF833U1 测试】您的短信转发通道测试成功，测试验证码 833100（来自 OpenWrt R2S）。",
    }

    client = MF833U1Client(host=cfg["host"], timeout=cfg["timeout"])
    failures = 0
    for t in targets:
        tname = t.get("name") or t.get("type")
        try:
            detail = push_target(
                t,
                sample,
                device_name=cfg["device_name"],
                include_meta=cfg["include_meta"],
                do_extract_code=cfg["extract_code"],
                dry_run=dry_run,
                client=client,
                default_route=cfg.get("push_route", "auto"),
                modem_host=cfg["host"],
            )
            extra = f" — {detail}" if detail else ""
            print(f"[OK]   {tname} ({t.get('type')}){extra}")
        except Exception as e:
            failures += 1
            print(f"[FAIL] {tname} ({t.get('type')}): {e}", file=sys.stderr)
    sys.exit(1 if failures else 0)


def main():
    p = argparse.ArgumentParser(description="ZTE MF833U1 CLI & SMS Forwarder (OpenWrt / macOS / Linux)")
    p.add_argument("--uci", default="", help="Path to OpenWrt UCI config (e.g. /etc/config/mf833u1-sms)")
    p.add_argument("--host", default="", help="Modem IP (default: from UCI or 192.168.0.1)")
    p.add_argument("--timeout", type=int, default=None, help="HTTP timeout seconds")
    sub = p.add_subparsers(dest="cmd", required=True)

    sub.add_parser("status", help="Show modem, RF, SIM, and modd status")

    sp_sms = sub.add_parser("sms", help="SMS operations")
    sms_sub = sp_sms.add_subparsers(dest="sms_cmd", required=True)
    p_list = sms_sub.add_parser("list", help="List SMS messages")
    p_list.add_argument("--store", choices=["nv", "sim", "all"], default="all")
    p_list.add_argument("--inbox-only", action="store_true", help="Only show inbox messages (tag 0/1)")
    p_send = sms_sub.add_parser("send", help="Send SMS")
    p_send.add_argument("number")
    p_send.add_argument("text")
    p_del = sms_sub.add_parser("delete", help="Delete SMS by ID")
    p_del.add_argument("id")

    sp_net = sub.add_parser("net", help="Network mode")
    sp_net.add_argument("mode", choices=["auto", "lte", "3g"])

    sp_test = sub.add_parser("test", help="Send a test SMS push to configured targets")
    sp_test.add_argument("--target", default="", help="Test only one named target from UCI config")
    sp_test.add_argument("--webhook-type", choices=["feishu", "dingtalk", "telegram", "bark", "generic"], default="")
    sp_test.add_argument("--webhook-url", default="")
    sp_test.add_argument("--webhook-secret", default="")
    sp_test.add_argument("--proxy", default="")
    sp_test.add_argument("--dry-run", action="store_true")

    sp_fwd = sub.add_parser("forward", help="Poll and forward SMS to configured webhook target(s)")
    sp_fwd.add_argument("--webhook-type", choices=["feishu", "dingtalk", "telegram", "bark", "generic"], default="feishu")
    sp_fwd.add_argument("--webhook-url", default="", help="Single webhook URL (overrides UCI targets)")
    sp_fwd.add_argument("--webhook-secret", default="", help="Optional signing secret (Feishu / DingTalk)")
    sp_fwd.add_argument("--proxy", default="", help="Optional proxy URL (http:// or socks5h://)")
    sp_fwd.add_argument("--device-name", default="", help="Device label shown in notifications")
    sp_fwd.add_argument("--store", choices=["nv", "sim", "all"], default="")
    sp_fwd.add_argument("--interval", type=int, default=None)
    sp_fwd.add_argument("--state-file", default="", help="Path to JSON seen state file")
    sp_fwd.add_argument("--db", default="", help="Alias for --state-file")
    sp_fwd.add_argument("--include-sent", action="store_true", help="Also forward outgoing/failed SMS")
    sp_fwd.add_argument("--skip-existing", dest="skip_existing", action="store_true", default=None)
    sp_fwd.add_argument("--no-skip-existing", dest="skip_existing", action="store_false")
    sp_fwd.add_argument("--force-skip-existing", action="store_true", help="Mark all current SMS as seen even if state exists")
    sp_fwd.add_argument("--auto-delete", dest="auto_delete", action="store_true", default=None)
    sp_fwd.add_argument("--once", action="store_true")
    sp_fwd.add_argument("--dry-run", action="store_true")

    args = p.parse_args()
    uci_cfg = parse_uci_file(args.uci) if args.uci else {}
    default_host = args.host or uci_cfg.get("global", {}).get("host") or "192.168.0.1"
    default_timeout = int(args.timeout if args.timeout is not None else (uci_cfg.get("global", {}).get("timeout") or 8))
    client = MF833U1Client(host=default_host, timeout=default_timeout)

    if args.cmd == "status":
        print(json.dumps(client.status(), ensure_ascii=False, indent=2))
    elif args.cmd == "sms":
        if args.sms_cmd == "list":
            print(json.dumps(client.list_sms(store=args.store, inbox_only=args.inbox_only), ensure_ascii=False, indent=2))
        elif args.sms_cmd == "send":
            print(json.dumps(client.send_sms(args.number, args.text), ensure_ascii=False))
        elif args.sms_cmd == "delete":
            print(json.dumps(client.delete_sms(args.id), ensure_ascii=False))
    elif args.cmd == "net":
        print(json.dumps(client.set_net_mode(args.mode), ensure_ascii=False))
    elif args.cmd == "test":
        # Populate dummy attributes shared with resolve_forward_config
        args.device_name = ""
        args.store = ""
        args.interval = None
        args.state_file = ""
        args.db = ""
        args.include_sent = False
        args.skip_existing = None
        args.auto_delete = None
        cfg = resolve_forward_config(args, uci_cfg)
        run_test_push(cfg, target_filter=args.target or None, dry_run=args.dry_run)
    elif args.cmd == "forward":
        cfg = resolve_forward_config(args, uci_cfg)
        run_forwarder(cfg, dry_run=args.dry_run, once=args.once, force_skip_existing=args.force_skip_existing)


if __name__ == "__main__":
    main()
