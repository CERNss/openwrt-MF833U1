'use strict';
'require view';
'require poll';
'require dom';
'require view.mf833u1-sms.common as mf';

var el = mf.el;

var callStatus = mf.declare('status', [], 25);
var callTestPush = mf.declare('test_push', ['target'], 60);
var callPollNow = mf.declare('poll_now', []);
var callServiceAction = mf.declare('service_action', ['action'], 30);
var callSetNetMode = mf.declare('set_net_mode', ['mode']);
var callSetTtl = mf.declare('set_ttl', ['val']);
var callSetCdrom = mf.declare('set_cdrom', ['step2']);
var callSetRoam = mf.declare('set_roam', ['enable']);
var callSetUsbName = mf.declare('set_usbname', ['name']);
var callModemReboot = mf.declare('modem_reboot', []);
var callSetWwanMode = mf.declare('set_wwan_mode', ['mode'], 40);
var callGetLogs = mf.declare('get_logs', ['lines']);

var NET_SELECT_MAP = {
	'NETWORK_auto': 'auto',
	'Only_LTE': 'lte',
	'Only_WCDMA': '3g'
};

var SIM_STATE_MAP = {
	'modem_init_complete': ['就绪', 'ok'],
	'modem_sim_undetected': ['未插卡', 'err'],
	'modem_undetected': ['未检测到 SIM', 'err'],
	'modem_waitpin': ['需要 PIN', 'warn'],
	'modem_waitpuk': ['需要 PUK', 'err'],
	'modem_sim_destroy': ['SIM 损坏', 'err'],
	'modem_imsi_waitnck': ['网络锁', 'warn']
};

function num(v) {
	var n = parseFloat(v);
	return isNaN(n) ? null : n;
}

function rsrpQuality(rsrp) {
	var v = num(rsrp);
	if (v === null)
		return null;
	if (v >= -85) return { label: '极佳', tone: 'ok', bars: 5 };
	if (v >= -95) return { label: '良好', tone: 'ok', bars: 4 };
	if (v >= -105) return { label: '一般', tone: 'warn', bars: 3 };
	if (v >= -115) return { label: '较弱', tone: 'err', bars: 2 };
	return { label: '很弱', tone: 'err', bars: 1 };
}

function signalBars(count, tone) {
	var kids = [];
	for (var i = 1; i <= 5; i++)
		kids.push(el('i', { 'class': i <= count ? 'on' : null, 'style': 'height:' + (4 + i * 4) + 'px' }));
	return el('span', { 'class': 'mf-bars is-' + (tone || 'ok'), 'title': count + ' / 5 格' }, kids);
}

function pppState(v) {
	var s = String(v || '').toLowerCase();
	if (!s) return null;
	if (s.indexOf('disconnecting') !== -1) return ['断开中', 'warn'];
	if (s.indexOf('disconnected') !== -1) return ['未拨号', 'err'];
	if (s.indexOf('connecting') !== -1) return ['拨号中', 'warn'];
	if (s.indexOf('connected') !== -1) return ['已连接', 'ok'];
	return [String(v), 'muted'];
}

function simState(m) {
	var raw = m.modem_main_state || m.sim_states || '';
	var hit = SIM_STATE_MAP[raw];
	if (hit)
		return hit;
	if (/ready/i.test(m.sim_states || ''))
		return ['就绪', 'ok'];
	return raw ? [raw, 'muted'] : null;
}

function logTone(line) {
	if (/error|fail|exception|traceback|失败|错误|异常/i.test(line)) return 'is-err';
	if (/warn|retry|timeout|重试|超时|警告/i.test(line)) return 'is-warn';
	if (/success|成功|已推送|已转发|delivered|forwarded|started|已启动/i.test(line)) return 'is-ok';
	return null;
}

return view.extend({
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	_busy: 0,
	_logExpanded: false,

	load: function() {
		return Promise.all([callStatus(), callGetLogs(80), mf.ensureStyle()]);
	},

	/* ---------------- helpers ---------------- */

	withBusy: function(promise) {
		var self = this;
		self._busy++;
		return Promise.resolve(promise).then(function(r) {
			self._busy--;
			return r;
		}, function(e) {
			self._busy--;
			throw e;
		});
	},

	modd: function() {
		var m = (this._data && this._data.modem) || {};
		return mf.isObj(m.modd) ? m.modd : null;
	},

	/* ---------------- hero ---------------- */

	renderHero: function(d) {
		var self = this;
		var svc = d.service || {};
		var m = d.modem || {};
		var online = !!d.modem_online;
		var carrier = m.spn_decoded || m.network_provider || '';
		var netType = m.network_type || '';
		var band = m.wan_active_band || '';
		var sim = online ? simState(m) : null;
		var unread = (m.sms_unread_num !== undefined && m.sms_unread_num !== null && m.sms_unread_num !== '') ? parseInt(m.sms_unread_num, 10) : null;

		var netPill = online && (carrier || netType)
			? mf.pill([carrier, netType ? (carrier ? ' · ' : '') + netType : '', band ? ' · ' + band : ''], 'info', 'is-lg')
			: null;

		var svcPill = svc.running
			? mf.pill(['● 转发服务运行中', svc.pid ? ' · PID ' + svc.pid : ''], 'ok')
			: mf.pill(svc.enabled ? '转发服务未运行' : '转发服务已禁用', svc.enabled ? 'err' : 'muted');

		var actions = [
			mf.btn(svc.running ? '重启服务' : '启动服务', {
				kind: 'apply',
				click: function() { return self.onServiceAction('restart'); }
			}),
			svc.running ? mf.btn('停止', {
				kind: 'negative',
				title: '停止短信转发守护进程',
				click: function() { return self.onServiceAction('stop'); }
			}) : null,
			mf.btn('立即查短信', {
				kind: 'action',
				disabled: !svc.running,
				title: svc.running ? '让守护进程立即轮询一次短信 (SIGUSR1)' : '服务未运行',
				click: function() { return self.onPollNow(); }
			}),
			mf.btn('一键测试推送', {
				kind: 'positive',
				click: function() { return self.onTestPush(); }
			})
		];

		return el('div', { 'class': 'mf-hero' }, [
			el('div', { 'class': 'mf-hero-main' }, [
				el('h2', { 'class': 'mf-hero-title' }, [
					mf.dot(online ? 'ok' : 'err'),
					mf.str(d.device_name, 'MF833U1'),
					mf.pill(online ? '在线' : '离线', online ? 'ok' : 'err'),
					netPill
				]),
				el('div', { 'class': 'mf-hero-sub' }, [
					svcPill,
					sim ? mf.pill('SIM ' + sim[0], sim[1]) : null,
					unread !== null && !isNaN(unread) ? mf.pill('未读短信 ' + unread, unread > 0 ? 'violet' : 'muted') : null,
					el('span', { 'class': 'mf-muted mf-mono' }, mf.str(d.host, '192.168.0.1')),
					el('span', { 'class': 'mf-muted' }, '· 每 10 秒自动刷新'),
					el('a', {
						'class': 'mf-linkbtn',
						'href': 'http://' + encodeURI(mf.str(d.host, '192.168.0.1')) + '/mod.html',
						'target': '_blank',
						'rel': 'noopener noreferrer',
						'title': '棒子自带的魔改后台（备用）'
					}, '棒子原生后台 ↗')
				])
			]),
			el('div', { 'class': 'mf-hero-actions' }, actions)
		]);
	},

	/* ---------------- KPI cards ---------------- */

	renderSignalCard: function(d) {
		var m = d.modem || {};
		if (!d.modem_online) {
			return mf.card('4G 射频信号', { icon: '📶' },
				mf.empty('📡', '暂无信号数据', '棒子离线，无法读取射频参数。'));
		}
		var q = rsrpQuality(m.lte_rsrp);
		var bar = parseInt(m.signalbar, 10);
		var bars = !isNaN(bar) && bar >= 0 ? Math.min(bar, 5) : (q ? q.bars : 0);
		var tone = q ? q.tone : (bars >= 4 ? 'ok' : bars >= 2 ? 'warn' : 'err');

		return mf.card('4G 射频信号', { icon: '📶' }, el('div', { 'class': 'mf-kpi' }, [
			el('div', { 'class': 'mf-row-between' }, [
				el('div', { 'class': 'mf-kpi-value' }, [
					num(m.lte_rsrp) !== null ? String(num(m.lte_rsrp)) : '—',
					el('span', { 'class': 'mf-kpi-unit' }, 'dBm RSRP')
				]),
				signalBars(bars, tone)
			]),
			el('div', { 'class': 'mf-row' }, [
				q ? mf.pill('信号' + q.label, q.tone) : mf.pill('无 LTE 信号', 'muted'),
				m.network_type ? mf.pill(m.network_type + (m.wan_active_band ? ' · ' + m.wan_active_band : ''), 'muted') : null
			]),
			el('div', { 'class': 'mf-kpi-meta' }, [
				el('span', {}, [el('span', { 'class': 'mf-muted' }, 'RSRQ '), el('b', {}, mf.str(m.lte_rsrq, '—')), el('span', { 'class': 'mf-muted' }, ' dB')]),
				el('span', {}, [el('span', { 'class': 'mf-muted' }, 'SINR '), el('b', {}, mf.str(m.lte_snr, '—')), el('span', { 'class': 'mf-muted' }, ' dB')])
			])
		]));
	},

	renderDialCard: function(d) {
		var m = d.modem || {};
		if (!d.modem_online) {
			return mf.card('拨号与流量', { icon: '🌐', iconTone: 'violet' },
				mf.empty('🔌', '棒子离线', mf.str(d.modem_error, '请检查 USB 连接与 wwan4g 接口。')));
		}
		var ppp = pppState(m.ppp_status);
		return mf.card('拨号与流量', { icon: '🌐', iconTone: 'violet' }, el('div', { 'class': 'mf-kpi' }, [
			el('div', { 'class': 'mf-row' }, [
				ppp ? mf.pill(ppp[0], ppp[1]) : mf.pill('状态未知', 'muted'),
				m.wan_apn ? mf.pill('APN ' + m.wan_apn, 'muted') : null
			]),
			el('div', {}, [
				el('div', { 'class': 'mf-small mf-muted' }, 'WAN IP'),
				el('div', { 'class': 'mf-row' }, [
					el('span', { 'class': 'mf-mono mf-strong', 'style': 'font-size:16px' }, mf.str(m.wan_ipaddr, '—')),
					m.wan_ipaddr ? mf.copyBtn(m.wan_ipaddr) : null
				])
			]),
			el('div', { 'class': 'mf-traffic' }, [
				el('div', { 'class': 'mf-traffic-cell' }, [
					el('div', { 'class': 'mf-small mf-muted' }, '↓ 下行累计'),
					el('div', { 'class': 'mf-traffic-v' }, mf.formatBytes(m.total_rx_bytes))
				]),
				el('div', { 'class': 'mf-traffic-cell' }, [
					el('div', { 'class': 'mf-small mf-muted' }, '↑ 上行累计'),
					el('div', { 'class': 'mf-traffic-v' }, mf.formatBytes(m.total_tx_bytes))
				])
			])
		]));
	},

	renderTtlCard: function(d) {
		var self = this;
		var modd = d.modem_online && mf.isObj((d.modem || {}).modd) ? d.modem.modd : null;
		var val = modd ? parseInt(modd.ttl_val, 10) : NaN;
		var active = modd ? (modd.ttl_active === true || modd.ttl_active === 'true') : false;
		var headline, status;

		if (!modd) {
			headline = '—';
			status = mf.pill('未连接 :8088 助手', 'muted');
		} else if (!val) {
			headline = '关闭';
			status = mf.pill('未改写 TTL', 'muted');
		} else if (active) {
			headline = String(val);
			status = mf.pill('生效中', 'ok');
		} else {
			headline = String(val);
			status = mf.pill('已配置但未生效', 'warn');
		}

		var control = mf.seg([
			{ value: 64, label: '64 (推荐)', title: '伪装成手机流量，绝大多数运营商推荐' },
			{ value: 65, label: '65', title: '经过一跳路由后变为 64' },
			{ value: 128, label: '128', title: '伪装为 Windows 默认 TTL' },
			{ value: 0, label: '关闭', title: '不改写 TTL' }
		], modd && !isNaN(val) ? val : null, function(v) {
			return self.withBusy(callSetTtl(parseInt(v, 10)).then(function(res) {
				if (!res || !res.ok) {
					mf.notify('设置 TTL 失败：' + mf.errText(res), 'danger');
					return false;
				}
				mf.notify(v === 0 ? '已关闭 TTL 改写' : '已将出口 TTL 固定为 ' + v);
				if (mf.isObj(res.modd) && self._data && self._data.modem) {
					self._data.modem.modd = res.modd;
					self.paint();
				}
				return true;
			}));
		}, { disabled: !modd });

		return mf.card('防限速 TTL', { icon: '🛡', iconTone: 'ok' }, el('div', { 'class': 'mf-kpi' }, [
			el('div', { 'class': 'mf-row-between' }, [
				el('div', { 'class': 'mf-kpi-value' }, [
					headline !== '关闭' && headline !== '—' ? el('span', { 'class': 'mf-kpi-unit' }, 'TTL') : null,
					headline
				]),
				status
			]),
			el('div', { 'class': 'mf-small mf-muted' }, '统一出口 TTL，避免运营商识别热点共享而限速。'),
			control
		]));
	},

	renderIfaceCard: function(d) {
		var self = this;
		var usb = d.usb_net || {};
		var svc = d.service || {};
		var targets = svc.enabled_targets || [];
		var mode = usb.wwan_mode;
		var linkUp = usb.operstate === 'up';

		var control = mf.seg([
			{ value: 'wan', label: '4G 上网+短信', title: 'wwan4g 作为默认路由出口' },
			{ value: 'sms-only', label: '仅短信防偷跑', title: '禁用默认路由，只用于收发短信' }
		], mode === 'wan' || mode === 'sms-only' ? mode : null, function(v) {
			return self.onSetWwanMode(v);
		});

		return mf.card('R2S 接口模式', { icon: '🔀', iconTone: 'warn' }, el('div', { 'class': 'mf-kpi' }, [
			el('div', { 'class': 'mf-row-between' }, [
				el('div', { 'class': 'mf-kpi-value', 'style': 'font-size:22px' }, [
					usb.device ? el('span', { 'class': 'mf-mono' }, usb.device) : '未检测到网卡'
				]),
				usb.device ? mf.pill(linkUp ? '链路 UP' : ('链路 ' + mf.str(usb.operstate, 'unknown')), linkUp ? 'ok' : 'warn') : mf.pill('无 ZTE 网卡', 'err')
			]),
			el('div', { 'class': 'mf-small mf-muted' }, mode === 'unconfigured' || !mode
				? 'wwan4g 接口尚未配置，选择下方模式即可自动创建。'
				: ('wwan4g' + (usb.wwan_device ? ' → ' + usb.wwan_device : '') + ' · ' + (mode === 'wan' ? '作为默认路由出口' : '不走默认路由，防止偷跑流量'))),
			control,
			el('div', {}, [
				el('div', { 'class': 'mf-small mf-muted', 'style': 'margin-bottom:4px' }, '已启用推送通道'),
				targets.length
					? el('div', { 'class': 'mf-chips' }, targets.map(function(t) {
						return el('span', { 'class': 'mf-row', 'style': 'gap:4px' }, [mf.typeBadge(t.type), el('span', { 'class': 'mf-small' }, mf.str(t.name))]);
					}))
					: el('span', { 'class': 'mf-small mf-tone-err' }, '无，请前往「转发设置」启用通道')
			])
		]));
	},

	/* ---------------- Controls & identity ---------------- */

	renderControls: function(d) {
		var self = this;
		var m = d.modem || {};
		var online = !!d.modem_online;
		var modd = online && mf.isObj(m.modd) ? m.modd : null;
		var netCur = NET_SELECT_MAP[m.net_select] || null;
		var roamOn = String(m.roam_setting_option || '').toLowerCase() === 'on';
		var cdrom = modd ? mf.str(modd.cdrom_step2) : '';

		var rows = [];

		rows.push(el('div', { 'class': 'mf-ctrl-row' }, [
			el('div', { 'class': 'mf-ctrl-label' }, [
				el('b', {}, '网络制式'),
				el('span', {}, online ? ('当前：' + mf.str(m.net_select, '未知')) : '棒子离线')
			]),
			el('div', { 'class': 'mf-ctrl-field' }, mf.seg([
				{ value: 'auto', label: '自动' },
				{ value: 'lte', label: '仅 4G' },
				{ value: '3g', label: '仅 3G' }
			], netCur, function(v) {
				return self.withBusy(callSetNetMode(v).then(function(res) {
					if (!mf.goformOk(res)) {
						mf.notify('切换网络制式失败：' + mf.errText(res), 'danger');
						return false;
					}
					mf.notify('已下发网络制式：' + ({ auto: '自动', lte: '仅 4G', '3g': '仅 3G' })[v] + '，棒子将重新搜网');
					return true;
				}));
			}, { disabled: !online }))
		]));

		rows.push(el('div', { 'class': 'mf-ctrl-row' }, [
			el('div', { 'class': 'mf-ctrl-label' }, [
				el('b', {}, '数据漫游'),
				el('span', {}, '出境或跨网时允许数据连接')
			]),
			el('div', { 'class': 'mf-ctrl-field' }, mf.toggle(roamOn, function(on) {
				return self.withBusy(callSetRoam(!!on).then(function(res) {
					if (!mf.goformOk(res)) {
						mf.notify('设置数据漫游失败：' + mf.errText(res), 'danger');
						return false;
					}
					mf.notify(on ? '已开启数据漫游' : '已关闭数据漫游');
					if (self._data && self._data.modem)
						self._data.modem.roam_setting_option = on ? 'on' : 'off';
					return true;
				}));
			}, null, { disabled: !online }))
		]));

		rows.push(el('div', { 'class': 'mf-ctrl-row' }, [
			el('div', { 'class': 'mf-ctrl-label' }, [
				el('b', {}, '第二步虚拟光盘'),
				el('span', {}, modd ? '隐藏后插电脑不再弹出驱动光盘（通常重启棒子后生效）' : '需要棒子 :8088 助手')
			]),
			el('div', { 'class': 'mf-ctrl-field' }, mf.seg([
				{ value: '0', label: '隐藏' },
				{ value: '2', label: '恢复' }
			], cdrom === '0' || cdrom === '2' ? cdrom : null, function(v) {
				return self.withBusy(callSetCdrom(v).then(function(res) {
					if (!res || !res.ok) {
						mf.notify('设置虚拟光盘失败：' + mf.errText(res), 'danger');
						return false;
					}
					mf.notify(v === '0' ? '已隐藏第二步虚拟光盘' : '已恢复第二步虚拟光盘');
					if (mf.isObj(res.modd) && self._data && self._data.modem)
						self._data.modem.modd = res.modd;
					return true;
				}));
			}, { disabled: !modd }))
		]));

		/* USB name row: the input node is persistent across polls */
		if (!this._usbInput) {
			this._usbInput = el('input', {
				'type': 'text',
				'class': 'cbi-input-text mf-input-inline',
				'maxlength': '32',
				'placeholder': '2~32 个 ASCII 字符',
				'spellcheck': 'false'
			});
			this._usbInput.addEventListener('input', function() { self._usbDirty = true; });
			this._usbInput.addEventListener('keydown', function(ev) {
				if (ev.key === 'Enter') {
					ev.preventDefault();
					self.onSaveUsbName();
				}
			});
		}
		if (!this._usbDirty && document.activeElement !== this._usbInput)
			this._usbInput.value = modd ? mf.str(modd.usb_product).replace(/^"|"$/g, '') : '';
		this._usbInput.disabled = !modd;

		rows.push(el('div', { 'class': 'mf-ctrl-row' }, [
			el('div', { 'class': 'mf-ctrl-label' }, [
				el('b', {}, 'USB 设备名'),
				el('span', {}, '电脑 / 路由器识别到的产品名称')
			]),
			el('div', { 'class': 'mf-ctrl-field' }, [
				this._usbInput,
				mf.btn('保存', {
					kind: 'save',
					small: true,
					disabled: !modd,
					click: function() { return self.onSaveUsbName(); }
				})
			])
		]));

		rows.push(el('div', { 'class': 'mf-ctrl-row' }, [
			el('div', { 'class': 'mf-ctrl-label' }, [
				el('b', {}, '重启棒子'),
				el('span', {}, '约 30~60 秒后自动恢复上网与短信')
			]),
			el('div', { 'class': 'mf-ctrl-field' }, mf.btn('重启 MF833U1', {
				kind: 'negative',
				small: true,
				disabled: !modd,
				title: modd ? null : '需要棒子 :8088 助手',
				click: function() { return self.onModemReboot(); }
			}))
		]));

		return mf.card('棒子控制', { icon: '⚙', large: true }, el('div', { 'class': 'mf-ctrl' }, rows));
	},

	renderIdentity: function(d) {
		var m = d.modem || {};
		var usb = d.usb_net || {};
		if (!d.modem_online) {
			return mf.card('硬件信息', { icon: '🔖', large: true },
				mf.empty('🔌', '无法读取硬件信息', '棒子离线时仅显示 R2S 侧网卡：' + (usb.device ? usb.device + ' (' + mf.str(usb.operstate, 'unknown') + ')' : '未检测到')));
		}
		var modd = mf.isObj(m.modd) ? m.modd : null;
		var memNode = null;
		if (modd && num(modd.mem_total_kb)) {
			var total = num(modd.mem_total_kb);
			var free = num(modd.mem_free_kb) || 0;
			var usedPct = Math.max(0, Math.min(100, Math.round((1 - free / total) * 100)));
			memNode = [
				el('span', { 'class': 'mf-num' }, '剩余 ' + mf.formatBytes(free * 1024) + ' / ' + mf.formatBytes(total * 1024)),
				el('span', { 'class': 'mf-meter', 'title': '已用 ' + usedPct + '%' }, el('i', { 'style': 'width:' + usedPct + '%' }))
			];
		}
		var sim = simState(m);

		return mf.card('硬件信息', { icon: '🔖', large: true }, mf.kv([
			['型号 / 固件', [mf.str(m.model_name, 'ZTE MF833U1'), m.wa_inner_version ? el('span', { 'class': 'mf-muted mf-small' }, m.wa_inner_version) : null]],
			m.hardware_version ? ['硬件版本', m.hardware_version] : null,
			['IMEI', m.imei ? [el('span', { 'class': 'mf-mono' }, m.imei), mf.copyBtn(m.imei)] : null],
			['ICCID', m.iccid ? [el('span', { 'class': 'mf-mono mf-break' }, m.iccid), mf.copyBtn(m.iccid)] : null],
			m.msisdn ? ['本机号码', [el('span', { 'class': 'mf-mono' }, m.msisdn), mf.copyBtn(m.msisdn)]] : null,
			['SIM 状态', sim ? mf.pill(sim[0], sim[1]) : null],
			['PCI / Cell ID', (m.lte_pci || m.cell_id) ? el('span', { 'class': 'mf-mono' }, mf.str(m.lte_pci, '—') + ' / ' + mf.str(m.cell_id, '—')) : null],
			['棒子内存', memNode || (modd ? null : el('span', { 'class': 'mf-muted' }, ':8088 助手未响应'))],
			['运行时间', modd ? mf.formatUptime(modd.uptime_sec) : null],
			modd && (modd.usb_pid || modd.usb_functions) ? ['USB 模式', el('span', { 'class': 'mf-mono mf-small' }, mf.str(modd.usb_pid) + (modd.usb_functions ? ' · ' + modd.usb_functions : ''))] : null,
			['R2S 网卡', usb.device ? el('span', { 'class': 'mf-mono' }, usb.device + ' (' + mf.str(usb.operstate, 'unknown') + ')') : null]
		]));
	},

	/* ---------------- Logs ---------------- */

	renderLogText: function(text) {
		var pre = this._logEl;
		var atBottom = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 24;
		var lines = String(text || '').split('\n').filter(function(l) { return l.trim() !== ''; });
		if (!lines.length) {
			dom.content(pre, [el('span', { 'class': 'mf-log-empty' }, '暂无 mf833u1-sms 运行日志')]);
			return;
		}
		dom.content(pre, lines.map(function(line) {
			var idx = line.indexOf(']: ');
			var tone = logTone(line);
			if (idx > 0 && idx < 90) {
				return el('span', { 'class': 'mf-log-line' + (tone ? ' ' + tone : '') }, [
					el('span', { 'class': 'mf-log-ts' }, line.substring(0, idx + 2)),
					line.substring(idx + 2)
				]);
			}
			return el('span', { 'class': 'mf-log-line' + (tone ? ' ' + tone : '') }, line);
		}));
		if (atBottom || !this._logPainted)
			pre.scrollTop = pre.scrollHeight;
		this._logPainted = true;
	},

	refreshLogs: function() {
		var self = this;
		return callGetLogs(this._logExpanded ? 200 : 80).then(function(res) {
			if (res && res.ok === false && !res.logs) {
				self.renderLogText('');
				return;
			}
			self.renderLogText(res && res.logs);
		});
	},

	/* ---------------- Actions ---------------- */

	onServiceAction: function(action) {
		var self = this;
		return this.withBusy(callServiceAction(action)).then(function(res) {
			if (res && res.ok)
				mf.notify(action === 'stop' ? '转发服务已停止' : '转发服务已' + (action === 'start' ? '启动' : '重启'));
			else
				mf.notify('服务操作失败：' + mf.errText(res), 'danger');
			return self.refreshNow(true);
		});
	},

	onPollNow: function() {
		var self = this;
		return this.withBusy(callPollNow()).then(function(res) {
			if (res && res.ok)
				mf.notify('已触发立即查短信，新短信将在几秒内推送');
			else
				mf.notify('触发失败：' + mf.errText(res, '服务未运行'), 'warning');
			window.setTimeout(function() { self.refreshLogs(); }, 2500);
		});
	},

	onTestPush: function() {
		return this.withBusy(callTestPush('')).then(function(res) {
			mf.showPushResults('推送通道测试结果', res);
		});
	},

	onSetWwanMode: function(mode) {
		var self = this;
		var isWan = mode === 'wan';
		return mf.confirm({
			title: '切换 R2S 接口模式',
			body: isWan
				? '将 wwan4g 设为 4G 上网出口（默认路由），局域网设备会通过 4G 流量上网，同时保留短信转发。'
				: '将 wwan4g 设为“仅短信”模式：禁用默认路由，R2S 只通过它访问棒子收发短信，不会消耗 4G 流量。',
			ok: isWan ? '切换为 4G 上网' : '切换为仅短信'
		}).then(function(yes) {
			if (!yes)
				return false;
			return self.withBusy(callSetWwanMode(mode)).then(function(res) {
				if (!res || !res.ok) {
					mf.notify('切换接口模式失败：' + mf.errText(res), 'danger');
					return false;
				}
				mf.notify(isWan ? '已切换为 4G 上网 + 短信模式' : '已切换为仅短信防偷跑模式');
				window.setTimeout(function() { self.refreshNow(true); }, 1500);
				return true;
			});
		});
	},

	onSaveUsbName: function() {
		var self = this;
		var name = (this._usbInput.value || '').trim();
		if (!/^[\x20-\x7e]{2,32}$/.test(name)) {
			mf.notify('USB 设备名需为 2~32 个英文 / 数字 / 符号（ASCII）字符', 'warning');
			return Promise.resolve();
		}
		return this.withBusy(callSetUsbName(name)).then(function(res) {
			if (!res || !res.ok) {
				mf.notify('修改 USB 设备名失败：' + mf.errText(res), 'danger');
				return;
			}
			self._usbDirty = false;
			mf.notify('USB 设备名已保存为「' + name + '」，重新插拔或重启棒子后生效');
			if (mf.isObj(res.modd) && self._data && self._data.modem)
				self._data.modem.modd = res.modd;
		});
	},

	onModemReboot: function() {
		var self = this;
		return mf.confirm({
			title: '重启 MF833U1？',
			body: '棒子将立即重启，期间 4G 上网和短信收发会中断约 30~60 秒，完成后自动恢复。',
			ok: '立即重启',
			danger: true
		}).then(function(yes) {
			if (!yes)
				return;
			return self.withBusy(callModemReboot()).then(function(res) {
				if (res && res.ok)
					mf.notify('已发送重启指令，请稍候约 1 分钟');
				else
					mf.notify('重启失败：' + mf.errText(res), 'danger');
			});
		});
	},

	/* ---------------- Refresh / paint ---------------- */

	paint: function() {
		var d = this._data || {};
		var offline = !d.modem_online;

		dom.content(this._heroEl, this.renderHero(d));
		dom.content(this._alertEl, offline
			? mf.banner('warn', '无法连接 MF833U1（' + mf.str(d.host, '192.168.0.1') + '）',
				mf.str(d.modem_error, '请检查棒子是否插在 R2S USB 口、wwan4g 接口是否已获取 192.168.0.x 地址，且 R2S LAN 网段不是 192.168.0.x。'))
			: (d.modem_online && !mf.isObj((d.modem || {}).modd)
				? mf.banner('info', '未检测到棒子 :8088 魔改助手', 'TTL、虚拟光盘、USB 设备名与重启功能依赖棒子上的 mf833_modd 服务，其余功能不受影响。')
				: null));
		dom.content(this._kpiEl, [
			this.renderSignalCard(d),
			this.renderDialCard(d),
			this.renderTtlCard(d),
			this.renderIfaceCard(d)
		]);
		/* Don't rebuild the control card while the user is typing the USB name:
		 * re-parenting the persistent input would blur it mid-edit. */
		if (!this._usbInput || document.activeElement !== this._usbInput || !this._ctrlEl.firstChild)
			dom.content(this._ctrlEl, this.renderControls(d));
		dom.content(this._idEl, this.renderIdentity(d));
	},

	refreshNow: function(force) {
		var self = this;
		if (this._busy > 0 && !force)
			return Promise.resolve();
		return Promise.all([callStatus(), this.refreshLogs()]).then(function(res) {
			var st = res[0];
			if (st && (st.ok !== false || st.service)) {
				self._data = st;
			} else if (self._data) {
				self._data.modem_online = false;
				self._data.modem_error = mf.errText(st, '状态读取失败');
			} else {
				self._data = { modem_online: false, modem_error: mf.errText(st, '状态读取失败'), service: {}, usb_net: {} };
			}
			if (self._busy > 0 && !force)
				return;
			self.paint();
		});
	},

	render: function(results) {
		var self = this;
		var st = results[0] || {};
		if (st.ok === false && !st.service)
			st = { modem_online: false, modem_error: mf.errText(st, '状态读取失败'), service: {}, usb_net: {} };
		this._data = st;

		this._heroEl = el('div', {});
		this._alertEl = el('div', {});
		this._kpiEl = el('div', { 'class': 'mf-grid-kpi' });
		this._ctrlEl = el('div', {});
		this._idEl = el('div', {});
		this._logEl = el('pre', { 'class': 'mf-log' });

		var expandBtn = el('button', { 'type': 'button', 'class': 'mf-iconbtn' }, '展开');
		expandBtn.addEventListener('click', function() {
			self._logExpanded = !self._logExpanded;
			self._logEl.classList.toggle('is-expanded', self._logExpanded);
			expandBtn.textContent = self._logExpanded ? '收起' : '展开';
			self.refreshLogs();
		});
		var refreshBtn = el('button', { 'type': 'button', 'class': 'mf-iconbtn' }, '刷新');
		refreshBtn.addEventListener('click', function() {
			refreshBtn.disabled = true;
			self.refreshLogs().then(function() { refreshBtn.disabled = false; });
		});

		var logCard = mf.card('运行日志', {
			icon: '📜',
			large: true,
			actions: [
				el('span', { 'class': 'mf-small mf-muted mf-mono' }, 'logread -e mf833u1-sms'),
				expandBtn,
				refreshBtn
			]
		}, this._logEl);

		var rootEl = mf.root('mf-overview', [
			this._heroEl,
			this._alertEl,
			this._kpiEl,
			el('div', { 'class': 'mf-grid-2 mf-mt' }, [this._ctrlEl, this._idEl]),
			el('div', { 'class': 'mf-mt' }, logCard)
		]);

		this.paint();
		this.renderLogText((results[1] && results[1].logs) || '');
		window.setTimeout(function() { self._logEl.scrollTop = self._logEl.scrollHeight; }, 60);

		poll.add(L.bind(function() { return this.refreshNow(false); }, this), 10);

		return rootEl;
	}
});
