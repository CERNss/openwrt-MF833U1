'use strict';
'require view';
'require rpc';
'require ui';
'require poll';
'require dom';

var callStatus = rpc.declare({
	object: 'luci.mf833u1-sms',
	method: 'status',
	expect: {}
});

var callTestPush = rpc.declare({
	object: 'luci.mf833u1-sms',
	method: 'test_push',
	params: ['target'],
	expect: {}
});

var callPollNow = rpc.declare({
	object: 'luci.mf833u1-sms',
	method: 'poll_now',
	expect: {}
});

var callServiceAction = rpc.declare({
	object: 'luci.mf833u1-sms',
	method: 'service_action',
	params: ['action'],
	expect: {}
});

var callSetNetMode = rpc.declare({
	object: 'luci.mf833u1-sms',
	method: 'set_net_mode',
	params: ['mode'],
	expect: {}
});

var callGetLogs = rpc.declare({
	object: 'luci.mf833u1-sms',
	method: 'get_logs',
	params: ['lines'],
	expect: {}
});

function formatBytes(val) {
	var n = parseFloat(val);
	if (isNaN(n) || n < 0)
		return '-';
	var units = ['B', 'KB', 'MB', 'GB', 'TB'];
	var idx = 0;
	while (n >= 1024 && idx < units.length - 1) {
		n /= 1024;
		idx++;
	}
	return n.toFixed(idx === 0 ? 0 : 2) + ' ' + units[idx];
}

function rsrpBadge(rsrp) {
	var v = parseFloat(rsrp);
	if (isNaN(v))
		return E('span', {}, '-');
	var label = '弱';
	var color = '#d9534f';
	if (v >= -85) {
		label = '极佳';
		color = '#2e9e5b';
	} else if (v >= -95) {
		label = '良好';
		color = '#5cb85c';
	} else if (v >= -105) {
		label = '一般';
		color = '#f0ad4e';
	}
	return E('span', {}, [
		E('strong', {}, v + ' dBm '),
		E('span', {
			'style': 'display:inline-block;padding:1px 6px;border-radius:3px;font-size:11px;color:#fff;background:' + color
		}, label)
	]);
}

function signalBars(bar) {
	var n = parseInt(bar, 10);
	if (isNaN(n) || n < 0)
		return '-';
	if (n > 5) n = 5;
	var bars = [];
	for (var i = 1; i <= 5; i++) {
		bars.push(E('span', {
			'style': 'display:inline-block;width:6px;margin-right:2px;vertical-align:bottom;border-radius:1px;' +
				'height:' + (4 + i * 3) + 'px;' +
				'background:' + (i <= n ? '#2e9e5b' : 'rgba(128,128,128,0.3)')
		}));
	}
	bars.push(E('span', { 'style': 'margin-left:6px;font-weight:bold;' }, n + ' / 5'));
	return E('span', {}, bars);
}

function kvTable(rows) {
	return E('table', { 'class': 'table' }, rows.map(function(row) {
		return E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td left', 'style': 'width:32%;font-weight:600;' }, row[0]),
			E('td', { 'class': 'td left' }, row[1])
		]);
	}));
}

function extractTtlSummary(modem) {
	var modd = modem && modem.modd;
	var moddTtl = modem && modem.modd_ttl;
	var src = null;
	if (modd && typeof modd === 'object') {
		for (var k in modd) {
			if (k.toLowerCase().indexOf('ttl') !== -1) {
				src = modd;
				break;
			}
		}
	}
	if (!src && moddTtl && typeof moddTtl === 'object')
		src = moddTtl;

	if (!src)
		return 'TTL=64（棒子内部已固化，未检测到 :8088 返回字段）';

	var parts = [];
	for (var key in src) {
		if (Object.prototype.hasOwnProperty.call(src, key)) {
			if (src === modd && key.toLowerCase().indexOf('ttl') === -1)
				continue;
			var val = src[key];
			parts.push(key + '=' + (typeof val === 'object' ? JSON.stringify(val) : String(val)));
		}
	}
	return parts.length ? parts.join(' | ') : 'TTL=64（棒子内部已固化）';
}

return view.extend({
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	load: function() {
		return Promise.all([
			callStatus(),
			callGetLogs(60)
		]);
	},

	renderStatusBody: function(data) {
		var self = this;
		var svc = data.service || {};
		var usb = data.usb_net || {};
		var m = data.modem || {};
		var host = data.host || '192.168.0.1';
		var targets = svc.enabled_targets || [];

		var svcBadge = svc.running
			? E('span', { 'style': 'padding:2px 8px;border-radius:3px;background:#2e9e5b;color:#fff;font-weight:600;' }, '运行中 (PID ' + svc.pid + ')')
			: E('span', { 'style': 'padding:2px 8px;border-radius:3px;background:#d9534f;color:#fff;font-weight:600;' }, svc.enabled ? '未运行' : '已禁用');

		var modemBadge = data.modem_online
			? E('span', { 'style': 'padding:2px 8px;border-radius:3px;background:#2e9e5b;color:#fff;font-weight:600;' }, '在线 (' + host + ')')
			: E('span', { 'style': 'padding:2px 8px;border-radius:3px;background:#d9534f;color:#fff;font-weight:600;' }, '离线 (' + host + ')');

		var wwanModeText = usb.wwan_mode === 'wan'
			? '4G WAN 上网 + 短信转发'
			: (usb.wwan_mode === 'sms-only' ? '纯短信网关（禁默认路由，防偷跑流量）' : '未配置 wwan4g 接口');

		var targetNodes = targets.length
			? targets.map(function(t) {
				return E('span', {
					'style': 'display:inline-block;margin:0 6px 4px 0;padding:2px 8px;border-radius:3px;background:rgba(46,158,91,0.16);border:1px solid rgba(46,158,91,0.45);font-size:12px;'
				}, t.name + ' (' + t.type + ')');
			})
			: E('span', { 'style': 'color:#d9534f;' }, '无（请前往“转发设置”启用至少一个通道）');

		var sections = [];

		// 1. Service & USB Summary
		sections.push(E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, '服务与 USB 连接状态'),
			E('div', { 'style': 'margin-bottom:12px;display:flex;flex-wrap:wrap;gap:8px;' }, [
				E('button', {
					'class': 'cbi-button cbi-button-apply',
					'click': ui.createHandlerFn(self, 'onServiceAction', 'restart')
				}, svc.running ? '重启转发服务' : '启动转发服务'),
				E('button', {
					'class': 'cbi-button cbi-button-negative',
					'disabled': svc.running ? null : 'disabled',
					'click': ui.createHandlerFn(self, 'onServiceAction', 'stop')
				}, '停止服务'),
				E('button', {
					'class': 'cbi-button cbi-button-action',
					'disabled': svc.running ? null : 'disabled',
					'click': ui.createHandlerFn(self, 'onPollNow')
				}, '立即轮询短信'),
				E('button', {
					'class': 'cbi-button cbi-button-positive',
					'click': ui.createHandlerFn(self, 'onTestPush')
				}, '一键测试推送'),
				E('a', {
					'class': 'cbi-button cbi-button-neutral',
					'href': 'http://' + host + '/mod.html',
					'target': '_blank',
					'rel': 'noopener noreferrer'
				}, '打开棒子魔改后台 (:80/mod.html)')
			]),
			kvTable([
				['短信转发服务', svcBadge],
				['MF833U1 状态', modemBadge],
				['已启用推送通道', E('span', {}, targetNodes)],
				['轮询间隔 / 去重记录', (svc.interval || 10) + ' 秒 / 已记录 ' + (svc.seen_count || 0) + ' 条（' + (svc.auto_delete ? '转发后自动删短信：开' : '自动删短信：关') + '）'],
				['USB CDC-ECM 网卡', usb.device ? (usb.device + ' (' + (usb.operstate || 'unknown') + ')') : '未检测到 ZTE (19d2) 网卡'],
				['R2S 接口模式 (wwan4g)', wwanModeText + (usb.wwan_device ? ' [' + usb.wwan_device + ']' : '')]
			])
		]));

		// 2. RF & Network
		if (!data.modem_online) {
			sections.push(E('div', { 'class': 'alert-message warning' }, [
				E('strong', {}, '无法连接到 MF833U1 (' + host + ')：'),
				E('span', {}, data.modem_error || '请检查棒子是否已插入 R2S USB 口、wwan4g 接口是否已获取 192.168.0.x 地址，且 R2S LAN 网段不为 192.168.0.x。')
			]));
		} else {
			var carrier = m.spn_decoded || m.network_provider || '-';
			var netModeSel = E('span', { 'style': 'display:inline-flex;gap:6px;align-items:center;flex-wrap:wrap;' }, [
				E('span', { 'style': 'margin-right:6px;' }, m.net_select || '-'),
				E('button', {
					'class': 'cbi-button cbi-button-neutral',
					'style': 'padding:2px 8px;font-size:12px;',
					'click': ui.createHandlerFn(self, 'onSetNetMode', 'auto')
				}, '自动'),
				E('button', {
					'class': 'cbi-button cbi-button-action',
					'style': 'padding:2px 8px;font-size:12px;',
					'click': ui.createHandlerFn(self, 'onSetNetMode', 'lte')
				}, '锁定 4G LTE'),
				E('button', {
					'class': 'cbi-button cbi-button-neutral',
					'style': 'padding:2px 8px;font-size:12px;',
					'click': ui.createHandlerFn(self, 'onSetNetMode', '3g')
				}, '仅 3G')
			]);

			sections.push(E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, '4G 射频信号与网络状态'),
				kvTable([
					['运营商 / 网络制式', carrier + ' · ' + (m.network_type || '-') + (m.wan_active_band ? ' (' + m.wan_active_band + ')' : '')],
					['信号格数', signalBars(m.signalbar)],
					['RSRP / RSRQ / SINR', E('span', {}, [
						rsrpBadge(m.lte_rsrp),
						E('span', { 'style': 'margin-left:12px;' }, 'RSRQ: ' + (m.lte_rsrq || '-') + ' dB'),
						E('span', { 'style': 'margin-left:12px;' }, 'SINR: ' + (m.lte_snr || '-') + ' dB')
					])],
					['小区 PCI / Cell ID', (m.lte_pci || '-') + ' / ' + (m.cell_id || '-')],
					['4G 拨号 / WAN IP / APN', (m.ppp_status || '-') + ' · ' + (m.wan_ipaddr || '-') + ' · APN: ' + (m.wan_apn || '-')],
					['累计流量 (下行 / 上行)', formatBytes(m.total_rx_bytes) + ' / ' + formatBytes(m.total_tx_bytes)],
					['未读短信数', E('strong', {}, String(m.sms_unread_num != null ? m.sms_unread_num : '-'))],
					['网络优选模式', netModeSel]
				])
			]));

			var devRows = [
				['设备型号 / 固件版本', (m.model_name || 'ZTE MF833U1') + ' / ' + (m.wa_inner_version || '-')],
				['IMEI / ICCID', (m.imei || '-') + ' / ' + (m.iccid || '-')],
				['SIM 状态 / 本机号码', (m.sim_states || m.modem_main_state || '-') + (m.msisdn ? ' / ' + m.msisdn : '')],
				['防限速 TTL 状态 (:8088)', E('span', { 'style': 'color:#2e9e5b;font-weight:600;' }, extractTtlSummary(m))]
			];

			if (m.modd && typeof m.modd === 'object') {
				var extras = [];
				for (var mk in m.modd) {
					if (Object.prototype.hasOwnProperty.call(m.modd, mk) && mk.toLowerCase().indexOf('ttl') === -1) {
						var mv = m.modd[mk];
						extras.push(mk + ': ' + (typeof mv === 'object' ? JSON.stringify(mv) : String(mv)));
					}
				}
				if (extras.length)
					devRows.push(['棒子轻量助手 (:8088/api/sys)', extras.join(' | ')]);
			}

			sections.push(E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, '设备信息与魔改助手状态'),
				kvTable(devRows)
			]));
		}

		return E('div', {}, sections);
	},

	onServiceAction: function(action) {
		var self = this;
		return callServiceAction(action).then(function(res) {
			if (res && res.ok) {
				ui.addNotification(null, E('p', {}, '服务操作 [' + action + '] 已执行。'), 'info');
			} else {
				ui.addNotification(null, E('p', {}, '服务操作失败：' + ((res && (res.error || res.stderr)) || '未知错误')), 'danger');
			}
			return self.refreshNow();
		});
	},

	onPollNow: function() {
		var self = this;
		return callPollNow().then(function(res) {
			if (res && res.ok) {
				ui.addNotification(null, E('p', {}, res.message || '已触发立即轮询短信。'), 'info');
			} else {
				ui.addNotification(null, E('p', {}, '触发轮询失败：' + ((res && res.error) || '服务未运行')), 'warning');
			}
			return self.refreshLogs();
		});
	},

	onTestPush: function() {
		return callTestPush('').then(function(res) {
			if (!res || !res.results || !res.results.length) {
				ui.addNotification(null, E('p', {}, (res && res.error) || '测试推送失败'), 'danger');
				return;
			}
			var items = res.results.map(function(r) {
				return E('li', { 'style': 'margin:4px 0;' }, [
					E('strong', { 'style': 'color:' + (r.ok ? '#2e9e5b' : '#d9534f') }, r.ok ? '[成功] ' : '[失败] '),
					E('span', {}, r.name + ' (' + r.type + ')' + (r.error ? '：' + r.error : ''))
				]);
			});
			ui.showModal('推送通道测试结果', [
				E('ul', { 'style': 'padding-left:18px;' }, items),
				E('div', { 'class': 'right' }, [
					E('button', {
						'class': 'cbi-button cbi-button-action',
						'click': ui.hideModal
					}, '关闭')
				])
			]);
		});
	},

	onSetNetMode: function(mode) {
		var self = this;
		return callSetNetMode(mode).then(function(res) {
			if (res && res.ok) {
				ui.addNotification(null, E('p', {}, '已下发网络模式切换：' + mode), 'info');
			} else {
				ui.addNotification(null, E('p', {}, '切换网络模式失败：' + ((res && res.error) || '未知错误')), 'danger');
			}
			return self.refreshNow();
		});
	},

	refreshLogs: function() {
		var self = this;
		return callGetLogs(60).then(function(logRes) {
			if (self._logEl) {
				self._logEl.textContent = (logRes && logRes.logs) ? logRes.logs : '暂无 mf833u1-sms 运行日志';
				self._logEl.scrollTop = self._logEl.scrollHeight;
			}
		});
	},

	refreshNow: function() {
		var self = this;
		return Promise.all([callStatus(), callGetLogs(60)]).then(function(res) {
			if (self._statusContainer)
				dom.content(self._statusContainer, self.renderStatusBody(res[0] || {}));
			if (self._logEl) {
				self._logEl.textContent = (res[1] && res[1].logs) ? res[1].logs : '暂无 mf833u1-sms 运行日志';
			}
		});
	},

	render: function(results) {
		var self = this;
		var statusData = results[0] || {};
		var logData = results[1] || {};

		this._statusContainer = E('div', {}, this.renderStatusBody(statusData));
		this._logEl = E('pre', {
			'style': 'max-height:260px;overflow:auto;padding:10px;border-radius:4px;font-size:12px;line-height:1.45;background:rgba(0,0,0,0.06);border:1px solid rgba(128,128,128,0.25);white-space:pre-wrap;word-break:break-all;'
		}, (logData && logData.logs) ? logData.logs : '暂无 mf833u1-sms 运行日志');

		poll.add(L.bind(this.refreshNow, this), 10);

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, 'MF833U1 4G 棒子状态概览'),
			E('div', { 'class': 'cbi-map-descr' }, '实时查看 ZTE MF833U1 4G 射频信号、防限速 TTL 状态、USB 网卡模式与短信转发服务运行情况（每 10 秒自动刷新）。'),
			this._statusContainer,
			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;' }, [
					E('h3', { 'style': 'margin:0;' }, '实时转发日志 (logread -e mf833u1-sms)'),
					E('button', {
						'class': 'cbi-button cbi-button-neutral',
						'click': ui.createHandlerFn(this, 'refreshLogs')
					}, '刷新日志')
				]),
				this._logEl
			])
		]);
	}
});
