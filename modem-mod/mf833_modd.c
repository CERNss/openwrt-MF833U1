#include <arpa/inet.h>
#include <ctype.h>
#include <netinet/in.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/types.h>
#include <unistd.h>

#define TTL_CFG_PATH "/etc_rw_mbb/mod/ttl_fix"

static void read_file_trim(const char *path, char *buf, size_t sz) {
    buf[0] = 0;
    FILE *f = fopen(path, "r");
    if (!f) return;
    if (fgets(buf, sz, f)) {
        size_t n = strlen(buf);
        while (n > 0 && (buf[n-1] == '\n' || buf[n-1] == '\r' || buf[n-1] == ' '))
            buf[--n] = 0;
    }
    fclose(f);
}

static void run_cmd_out(const char *cmd, char *buf, size_t sz) {
    buf[0] = 0;
    FILE *p = popen(cmd, "r");
    if (!p) return;
    size_t n = fread(buf, 1, sz - 1, p);
    buf[n] = 0;
    pclose(p);
    while (n > 0 && (buf[n-1] == '\n' || buf[n-1] == '\r'))
        buf[--n] = 0;
}

static void json_escape(const char *in, char *out, size_t sz) {
    size_t j = 0;
    for (size_t i = 0; in[i] && j + 2 < sz; i++) {
        unsigned char c = (unsigned char)in[i];
        if (c == '"' || c == '\\') { out[j++] = '\\'; out[j++] = c; }
        else if (c >= 32 && c < 127) { out[j++] = c; }
        else if (c == '\n') { out[j++] = ' '; }
    }
    out[j] = 0;
}

static void url_decode(const char *src, char *dst, size_t sz) {
    size_t j = 0;
    for (size_t i = 0; src[i] && j + 1 < sz; i++) {
        if (src[i] == '%' && isxdigit((unsigned char)src[i+1]) && isxdigit((unsigned char)src[i+2])) {
            char hx[3] = { src[i+1], src[i+2], 0 };
            dst[j++] = (char)strtol(hx, NULL, 16);
            i += 2;
        } else if (src[i] == '+') {
            dst[j++] = ' ';
        } else {
            dst[j++] = src[i];
        }
    }
    dst[j] = 0;
}

static int get_query_param(const char *query, const char *key, char *val, size_t sz) {
    val[0] = 0;
    if (!query) return 0;
    size_t klen = strlen(key);
    const char *p = query;
    while (*p) {
        if (strncmp(p, key, klen) == 0 && p[klen] == '=') {
            p += klen + 1;
            const char *end = strchr(p, '&');
            size_t len = end ? (size_t)(end - p) : strlen(p);
            char raw[256];
            if (len >= sizeof(raw)) len = sizeof(raw) - 1;
            memcpy(raw, p, len);
            raw[len] = 0;
            url_decode(raw, val, sz);
            return 1;
        }
        p = strchr(p, '&');
        if (!p) break;
        p++;
    }
    return 0;
}

static void apply_ttl(int ttl) {
    system("mkdir -p /etc_rw_mbb/mod");
    FILE *f = fopen(TTL_CFG_PATH, "w");
    if (f) { fprintf(f, "%d\n", ttl); fclose(f); }
    system("iptables -t mangle -F POSTROUTING 2>/dev/null");
    if (ttl > 0 && ttl <= 255) {
        char cmd[128];
        snprintf(cmd, sizeof(cmd), "iptables -t mangle -A POSTROUTING -j TTL --ttl-set %d 2>/dev/null", ttl);
        system(cmd);
    }
}

static void build_sys_json(char *out, size_t sz) {
    char ttl_cfg[16], ttl_chk[512], uptime[64], meminfo[512];
    char pid[32], funcs[128], prod[128], cdrom2[16];
    char e_funcs[256], e_prod[256];

    read_file_trim(TTL_CFG_PATH, ttl_cfg, sizeof(ttl_cfg));
    if (!ttl_cfg[0]) strcpy(ttl_cfg, "0");
    run_cmd_out("iptables -t mangle -L POSTROUTING -n 2>/dev/null", ttl_chk, sizeof(ttl_chk));
    int ttl_active = (strstr(ttl_chk, "TTL set to") != NULL) ? 1 : 0;

    read_file_trim("/proc/uptime", uptime, sizeof(uptime));
    double up_sec = atof(uptime);

    long mem_total = 0, mem_free = 0;
    FILE *mf = fopen("/proc/meminfo", "r");
    if (mf) {
        while (fgets(meminfo, sizeof(meminfo), mf)) {
            if (strncmp(meminfo, "MemTotal:", 9) == 0) mem_total = atol(meminfo + 9);
            else if (strncmp(meminfo, "MemFree:", 8) == 0) mem_free = atol(meminfo + 8);
        }
        fclose(mf);
    }

    read_file_trim("/sys/class/android_usb/android0/idProduct", pid, sizeof(pid));
    read_file_trim("/sys/class/android_usb/android0/functions", funcs, sizeof(funcs));
    run_cmd_out("nv get PRODUCT_TSP 2>/dev/null", prod, sizeof(prod));
    run_cmd_out("nv get need_support_cdrom_step2 2>/dev/null", cdrom2, sizeof(cdrom2));

    json_escape(funcs, e_funcs, sizeof(e_funcs));
    json_escape(prod, e_prod, sizeof(e_prod));

    snprintf(out, sz,
        "{\"ok\":true,\"ttl_val\":%d,\"ttl_active\":%s,\"uptime_sec\":%.0f,"
        "\"mem_total_kb\":%ld,\"mem_free_kb\":%ld,"
        "\"usb_pid\":\"%s\",\"usb_functions\":\"%s\","
        "\"usb_product\":\"%s\",\"cdrom_step2\":\"%s\"}",
        atoi(ttl_cfg), ttl_active ? "true" : "false", up_sec,
        mem_total, mem_free, pid, e_funcs, e_prod, cdrom2);
}

static void send_json(int fd, const char *body) {
    char hdr[512];
    int blen = (int)strlen(body);
    int hlen = snprintf(hdr, sizeof(hdr),
        "HTTP/1.1 200 OK\r\n"
        "Content-Type: application/json; charset=utf-8\r\n"
        "Access-Control-Allow-Origin: *\r\n"
        "Cache-Control: no-store\r\n"
        "Connection: close\r\n"
        "Content-Length: %d\r\n\r\n", blen);
    send(fd, hdr, hlen, 0);
    send(fd, body, blen, 0);
}

static void handle_client(int fd) {
    char req[2048];
    ssize_t n = recv(fd, req, sizeof(req) - 1, 0);
    if (n <= 0) return;
    req[n] = 0;

    char method[16] = {0}, uri[512] = {0};
    if (sscanf(req, "%15s %511s", method, uri) != 2) return;

    char *q = strchr(uri, '?');
    if (q) { *q = 0; q++; }

    char resp[1536];
    if (strcmp(uri, "/api/sys") == 0) {
        build_sys_json(resp, sizeof(resp));
        send_json(fd, resp);
    } else if (strcmp(uri, "/api/ttl") == 0) {
        char v[16];
        if (get_query_param(q, "val", v, sizeof(v))) {
            int tv = atoi(v);
            if (tv == 0 || tv == 64 || tv == 65 || tv == 128) {
                apply_ttl(tv);
                build_sys_json(resp, sizeof(resp));
                send_json(fd, resp);
                return;
            }
        }
        send_json(fd, "{\"ok\":false,\"error\":\"allowed val: 0,64,65,128\"}");
    } else if (strcmp(uri, "/api/cdrom") == 0) {
        char v[16];
        if (get_query_param(q, "step2", v, sizeof(v)) && (strcmp(v, "0") == 0 || strcmp(v, "2") == 0)) {
            char cmd[128];
            snprintf(cmd, sizeof(cmd), "nv set need_support_cdrom_step2=%s && nv save", v);
            system(cmd);
            build_sys_json(resp, sizeof(resp));
            send_json(fd, resp);
            return;
        }
        send_json(fd, "{\"ok\":false,\"error\":\"allowed step2: 0 or 2\"}");
    } else if (strcmp(uri, "/api/usbname") == 0) {
        char v[64], clean[40];
        if (get_query_param(q, "name", v, sizeof(v))) {
            size_t j = 0;
            for (size_t i = 0; v[i] && j < 32; i++) {
                unsigned char c = (unsigned char)v[i];
                if (isalnum(c) || c == ' ' || c == '-' || c == '_') clean[j++] = (char)c;
            }
            clean[j] = 0;
            if (j >= 2) {
                char cmd[160];
                snprintf(cmd, sizeof(cmd), "nv set PRODUCT_TSP=\"%s\" && nv save", clean);
                system(cmd);
                build_sys_json(resp, sizeof(resp));
                send_json(fd, resp);
                return;
            }
        }
        send_json(fd, "{\"ok\":false,\"error\":\"invalid name\"}");
    } else if (strcmp(uri, "/api/adb") == 0) {
        char v[16];
        if (get_query_param(q, "enable", v, sizeof(v)) && (strcmp(v, "0") == 0 || strcmp(v, "1") == 0)) {
            char cmd[128];
            snprintf(cmd, sizeof(cmd), "echo %s > /sys/devices/virtual/android_usb/android0/adb_enable 2>/dev/null", v);
            system(cmd);
            send_json(fd, "{\"ok\":true,\"msg\":\"adb_enable toggled\"}");
            return;
        }
        send_json(fd, "{\"ok\":false,\"error\":\"enable must be 0 or 1\"}");
    } else if (strcmp(uri, "/api/reboot") == 0) {
        send_json(fd, "{\"ok\":true,\"msg\":\"rebooting\"}");
        close(fd);
        sleep(1);
        system("reboot");
        return;
    } else {
        send_json(fd, "{\"ok\":true,\"service\":\"mf833_modd\"}");
    }
}

int main(void) {
    signal(SIGPIPE, SIG_IGN);
    signal(SIGCHLD, SIG_IGN);

    char ttl_cfg[16];
    read_file_trim(TTL_CFG_PATH, ttl_cfg, sizeof(ttl_cfg));
    if (ttl_cfg[0]) {
        int tv = atoi(ttl_cfg);
        if (tv > 0 && tv <= 255) apply_ttl(tv);
    }

    int srv = socket(AF_INET, SOCK_STREAM, 0);
    if (srv < 0) return 1;
    int yes = 1;
    setsockopt(srv, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof(yes));

    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_port = htons(8088);
    addr.sin_addr.s_addr = htonl(INADDR_ANY);

    if (bind(srv, (struct sockaddr *)&addr, sizeof(addr)) < 0) return 2;
    if (listen(srv, 8) < 0) return 3;

    while (1) {
        int cfd = accept(srv, NULL, NULL);
        if (cfd < 0) continue;
        struct timeval tv = {3, 0};
        setsockopt(cfd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
        handle_client(cfd);
        close(cfd);
    }
    return 0;
}
