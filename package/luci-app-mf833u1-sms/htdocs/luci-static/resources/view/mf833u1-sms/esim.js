'use strict';
'require view';
'require dom';
'require ui';
'require view.mf833u1-sms.common as mf';

var el = mf.el;

/* lpac talks to the eUICC over a single AT serial port: every lpac call is
 * serialised through lpacOp(), and slow calls get a longer client timeout. */
var callStatus = mf.declare('esim_status', [], 20);
var callSaveConfig = mf.declare('esim_save_config', ['at_device', 'custom_aid', 'proxy', 'auto_refresh'], 20);
var callChipInfo = mf.declare('esim_chip_info', ['device', 'custom_aid'], 45);
var callProfileList = mf.declare('esim_profile_list', ['device', 'custom_aid'], 45);
var callDownload = mf.declare('esim_profile_download',
	['activation_code', 'smdp', 'matching_id', 'confirm_code', 'imei', 'device', 'custom_aid', 'proxy'], 150);
var callProfileAction = mf.declare('esim_profile_action',
	['action', 'iccid', 'nickname', 'refresh_modem', 'device', 'custom_aid'], 75);
var callNotifications = mf.declare('esim_notifications',
	['action', 'seq_number', 'device', 'custom_aid', 'proxy'], 100);
var callRefreshModem = mf.declare('esim_refresh_modem', ['device'], 25);

var OP_LABELS = {
	install: ['安装', 'info'],
	enable: ['启用', 'ok'],
	disable: ['停用', 'muted'],
	'delete': ['删除', 'err']
};

var jsQrPromise = null;
function loadJsQr() {
	if (typeof window.jsQR === 'function')
		return Promise.resolve(window.jsQR);
	if (jsQrPromise)
		return jsQrPromise;
	jsQrPromise = new Promise(function(resolve, reject) {
		var s = document.createElement('script');
		s.src = L.resource('view/mf833u1-sms/jsqr.min.js');
		s.async = true;
		s.onload = function() {
			if (typeof window.jsQR === 'function') {
				resolve(window.jsQR);
			} else {
				jsQrPromise = null;
				reject(new Error('jsQR 解码器初始化失败'));
			}
		};
		s.onerror = function() {
			jsQrPromise = null;
			reject(new Error('无法加载本地二维码解码库 jsqr.min.js'));
		};
		document.head.appendChild(s);
	});
	return jsQrPromise;
}

function hasDisplayMedia() {
	return !!(navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === 'function');
}

function isMacOS() {
	return /mac/i.test(navigator.platform || navigator.userAgent || '');
}

function fileToCanvas(file, maxSide) {
	maxSide = maxSide || 3200;
	return new Promise(function(resolve, reject) {
		var url = URL.createObjectURL(file);
		var img = new Image();
		img.onload = function() {
			URL.revokeObjectURL(url);
			var w = img.naturalWidth || img.width;
			var h = img.naturalHeight || img.height;
			if (!w || !h) {
				reject(new Error('无法读取图片尺寸'));
				return;
			}
			var scale = Math.min(1, maxSide / Math.max(w, h));
			var cw = Math.max(1, Math.round(w * scale));
			var ch = Math.max(1, Math.round(h * scale));
			var canvas = document.createElement('canvas');
			canvas.width = cw;
			canvas.height = ch;
			var ctx = canvas.getContext('2d');
			ctx.fillStyle = '#ffffff';
			ctx.fillRect(0, 0, cw, ch);
			ctx.drawImage(img, 0, 0, cw, ch);
			resolve(canvas);
		};
		img.onerror = function() {
			URL.revokeObjectURL(url);
			reject(new Error('无法解码图片文件'));
		};
		img.src = url;
	});
}

function runJsQrPass(jsQR, sourceCanvas, maxSide, addMargin) {
	var sw = sourceCanvas.width;
	var sh = sourceCanvas.height;
	var scale = maxSide ? Math.min(1, maxSide / Math.max(sw, sh)) : 1;
	var dw = Math.max(1, Math.round(sw * scale));
	var dh = Math.max(1, Math.round(sh * scale));
	var pad = addMargin ? Math.max(16, Math.round(Math.min(dw, dh) * 0.08)) : 0;
	var tmp = document.createElement('canvas');
	tmp.width = dw + pad * 2;
	tmp.height = dh + pad * 2;
	var ctx = tmp.getContext('2d', { willReadFrequently: true });
	ctx.fillStyle = '#ffffff';
	ctx.fillRect(0, 0, tmp.width, tmp.height);
	ctx.drawImage(sourceCanvas, 0, 0, sw, sh, pad, pad, dw, dh);
	var imgData = ctx.getImageData(0, 0, tmp.width, tmp.height);
	var res = jsQR(imgData.data, imgData.width, imgData.height, { inversionAttempts: 'attemptBoth' });
	return res && res.data ? String(res.data) : '';
}

function decodeCanvasQr(canvas) {
	var nativeP = Promise.resolve('');
	if (typeof window.BarcodeDetector === 'function') {
		nativeP = Promise.resolve().then(function() {
			var detector = new window.BarcodeDetector({ formats: ['qr_code'] });
			return detector.detect(canvas);
		}).then(function(codes) {
			return (codes && codes.length && codes[0].rawValue) ? String(codes[0].rawValue) : '';
		}).catch(function() { return ''; });
	}
	return nativeP.then(function(val) {
		if (val)
			return val;
		return loadJsQr().then(function(jsQR) {
			var found = runJsQrPass(jsQR, canvas, 1600, true);
			if (found)
				return found;
			if (Math.max(canvas.width, canvas.height) > 900) {
				found = runJsQrPass(jsQR, canvas, 900, true);
				if (found)
					return found;
			}
			return runJsQrPass(jsQR, canvas, 600, true);
		});
	});
}

/* Mirrors handle_esim_profile_download() parsing in the rpcd backend */
function parseActivation(code) {
	var act = String(code || '').trim();
	if (!act)
		return null;
	var cleaned = /^lpa:/i.test(act) ? act.substring(4) : act;
	var parts = cleaned.split('$');
	if (parts.length >= 3 && parts[0] === '1') {
		return {
			ok: !!parts[1].trim(),
			smdp: parts[1].trim(),
			matching_id: parts[2].trim(),
			oid: parts.length > 3 ? parts[3].trim() : '',
			cc_required: parts.length > 4 && parts[4].trim() === '1'
		};
	}
	if (parts.length >= 2 && parts[0].indexOf('.') !== -1)
		return { ok: true, smdp: parts[0].trim(), matching_id: parts[1].trim(), oid: '', cc_required: false };
	return { ok: false };
}

function isSimMissing(res) {
	if (!res)
		return false;
	var e = String(res.error || '');
	return !!res.sim_missing || e.indexOf('euicc_init') !== -1 || e.indexOf('未检测到 SIM') !== -1;
}

function kb(bytes) {
	var n = parseFloat(bytes);
	if (isNaN(n))
		return '—';
	return (n / 1024).toFixed(n >= 102400 ? 0 : 1) + ' KB';
}

/*
 * Cross-instance serial-port guard. A timed-out RPC does not mean lpac has
 * stopped on the router, so after a timeout we keep the port "busy" until the
 * backend's own lpac timeout has surely elapsed — even across tab switches.
 */
var BUSY_KEY = 'mf833u1-sms.esim.busy';

/* seconds the backend may keep lpac running for each kind of operation */
var HOLD = { chip: 30, list: 30, download: 105, action: 45, notif: 70, refresh: 12 };

function readBusy() {
	try {
		var raw = window.sessionStorage.getItem(BUSY_KEY);
		if (!raw)
			return null;
		var b = JSON.parse(raw);
		if (!b || !b.until || b.until <= Date.now()) {
			window.sessionStorage.removeItem(BUSY_KEY);
			return null;
		}
		return b;
	} catch (e) {
		return null;
	}
}

function writeBusy(label, holdSec) {
	try {
		window.sessionStorage.setItem(BUSY_KEY, JSON.stringify({ label: label, until: Date.now() + holdSec * 1000 }));
	} catch (e) {}
}

function clearBusy() {
	try { window.sessionStorage.removeItem(BUSY_KEY); } catch (e) {}
}

function shortJson(v) {
	try {
		return JSON.stringify(v, null, 2);
	} catch (e) {
		return String(v);
	}
}

return view.extend({
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	_lock: null,
	_chip: null,
	_profiles: null,
	_notifs: null,
	_dl: null,
	_dlDraft: null,

	load: function() {
		return Promise.all([callStatus(), mf.ensureStyle()]).then(function(r) { return r[0]; });
	},

	/* ---------------- state helpers ---------------- */

	params: function() {
		var st = this._st || {};
		return {
			device: (this._devSelect && this._devSelect.value) || st.at_device || '',
			aid: st.custom_aid || '',
			proxy: st.proxy || ''
		};
	},

	/*
	 * lpacOp(label, holdSec, fn): run fn with exclusive use of the AT port.
	 * holdSec = how long the backend may keep lpac running; if any lpac reply
	 * inside fn times out (see track()), the port stays reserved until then.
	 */
	lpacOp: function(label, holdSec, fn) {
		var self = this;
		if (this._lock) {
			mf.notify('「' + this._lock + '」仍在进行中，请稍候（同一 AT 串口不能并发访问）', 'warning');
			return Promise.resolve();
		}
		var busy = readBusy();
		if (busy) {
			mf.notify('上次「' + busy.label + '」请求超时，lpac 可能仍在棒子上运行；为避免串口冲突，请约 ' +
				Math.ceil((busy.until - Date.now()) / 1000) + ' 秒后再试。', 'warning');
			this.paintLock();
			return Promise.resolve();
		}
		this._lock = label;
		this._sawTimeout = false;
		writeBusy(label, holdSec);
		this.paintLock();
		var done = function() {
			if (!self._sawTimeout)
				clearBusy();
			self._lock = null;
			self.paintLock();
		};
		return Promise.resolve().then(fn).then(function(r) { done(); return r; }, function(e) { done(); throw e; });
	},

	/* Inspect every lpac reply; a timeout keeps the persisted busy deadline */
	track: function(res) {
		if (res && res.timeout)
			this._sawTimeout = true;
		return res;
	},

	/* Switch to the next step inside one lpacOp and extend the reservation */
	stage: function(label, holdSec) {
		this._lock = label;
		if (!this._sawTimeout)
			writeBusy(label, holdSec);
		this.paintLock();
	},

	paintLock: function() {
		var self = this;
		if (!this._lockEl)
			return;
		if (this._lockTimer) {
			window.clearInterval(this._lockTimer);
			this._lockTimer = null;
		}
		if (this._lock) {
			dom.content(this._lockEl, el('span', { 'class': 'mf-pill is-info' }, [el('span', { 'class': 'mf-spin' }), ' 正在' + this._lock + '…']));
			return;
		}
		var busy = readBusy();
		if (!busy) {
			dom.content(this._lockEl, null);
			return;
		}
		var tick = function() {
			var b = readBusy();
			if (!b) {
				window.clearInterval(self._lockTimer);
				self._lockTimer = null;
				dom.content(self._lockEl, null);
				return;
			}
			dom.content(self._lockEl, el('span', { 'class': 'mf-pill is-warn', 'title': '上次请求超时，lpac 可能仍在运行' },
				'⏳ 串口保护中：「' + b.label + '」可能仍在运行，' + Math.ceil((b.until - Date.now()) / 1000) + ' 秒后可操作'));
		};
		tick();
		this._lockTimer = window.setInterval(tick, 1000);
	},

	saveConfig: function(cfg) {
		var self = this;
		return callSaveConfig(cfg.at_device, cfg.custom_aid, cfg.proxy, !!cfg.auto_refresh).then(function(res) {
			if (res && res.ok) {
				var st = self._st || {};
				st.at_device = cfg.at_device;
				st.custom_aid = cfg.custom_aid;
				st.proxy = cfg.proxy;
				st.auto_refresh = !!cfg.auto_refresh;
				return true;
			}
			mf.notify('保存 eSIM 配置失败：' + mf.errText(res), 'danger');
			return false;
		});
	},

	/* ---------------- lpac operations ---------------- */

	doChip: function() {
		var self = this;
		var p = this.params();
		this._chip = { loading: true };
		this.paintChip();
		return callChipInfo(p.device, p.aid).then(function(res) {
			self.track(res);
			self._chip = res;
			self.paintChip();
			return res;
		});
	},

	doProfiles: function() {
		var self = this;
		var p = this.params();
		this._profiles = { loading: true };
		this.paintProfiles();
		return callProfileList(p.device, p.aid).then(function(res) {
			self.track(res);
			self._profiles = res;
			self.paintProfiles();
			return res;
		});
	},

	doNotifs: function() {
		var self = this;
		var p = this.params();
		this._notifs = { loading: true };
		this.paintNotifs();
		return callNotifications('list', undefined, p.device, p.aid, p.proxy).then(function(res) {
			self.track(res);
			self._notifs = res;
			self.paintNotifs();
			return res;
		});
	},

	readAll: function() {
		var self = this;
		return this.lpacOp('读取 eUICC 芯片', HOLD.chip, function() {
			return self.doChip().then(function(res) {
				if (!res || !res.ok) {
					self._profiles = isSimMissing(res) ? null : { ok: false, error: '芯片读取失败，未加载 Profile 列表' };
					self.paintProfiles();
					return;
				}
				self.stage('读取 Profile 列表', HOLD.list);
				return self.doProfiles();
			});
		});
	},

	onRefreshModem: function() {
		var self = this;
		return mf.confirm({
			title: '刷新基带',
			body: '将通过 AT+CFUN=0 → 1 重启棒子射频，4G 网络会中断约 5~10 秒。切换 Profile 后若未自动驻网可使用此功能。',
			ok: '刷新基带'
		}).then(function(yes) {
			if (!yes)
				return;
			return self.lpacOp('刷新基带', HOLD.refresh, function() {
				return callRefreshModem(self.params().device).then(function(res) {
					self.track(res);
					if (res && res.ok)
						mf.notify(mf.str(res.message, '基带已刷新'));
					else
						mf.notify('基带刷新失败：' + mf.errText(res), 'danger');
				});
			});
		});
	},

	onProfileAction: function(action, prof) {
		var self = this;
		var title = [prof.provider, prof.name].filter(function(x) { return !!x; }).join(' · ') || prof.iccid;
		var autoRefresh = this._st ? this._st.auto_refresh !== false : true;

		var confirmP;
		if (action === 'enable') {
			confirmP = mf.confirm({
				title: '启用并切换 Profile',
				body: '将启用「' + title + '」，当前启用的号码会自动停用。' + (autoRefresh
					? '完成后会自动刷新基带（AT+CFUN），4G 网络中断约 10 秒。'
					: '已关闭自动刷新基带，切换后可能需要手动点击「刷新基带」。'),
				ok: '启用并切卡'
			});
		} else if (action === 'disable') {
			confirmP = mf.confirm({
				title: '停用 Profile',
				body: '停用「' + title + '」后棒子将没有可用号码，无法上网与收发短信，直到你启用另一个 Profile。',
				ok: '停用'
			});
		} else if (action === 'delete') {
			confirmP = mf.confirm({
				title: '永久删除 Profile',
				body: '删除操作不可逆：该 eSIM 号码会从芯片中永久抹除，若要再次使用必须向运营商重新申请激活码。',
				quote: title + '\nICCID ' + prof.iccid,
				ok: '我已了解，永久删除',
				danger: true
			});
		} else if (action === 'nickname') {
			confirmP = mf.promptText({
				title: '修改备注',
				label: '备注名称（留空可清除）',
				value: prof.nickname || '',
				placeholder: '例如：主号 / 出差卡',
				maxlength: 64
			});
		}

		return confirmP.then(function(answer) {
			if (answer === false || answer === null || answer === undefined)
				return;
			var nickname = action === 'nickname' ? String(answer).trim() : '';
			var p = self.params();
			var labels = { enable: '启用 Profile', disable: '停用 Profile', 'delete': '删除 Profile', nickname: '修改备注' };
			return self.lpacOp(labels[action], HOLD.action, function() {
				return callProfileAction(action, prof.iccid, nickname, autoRefresh, p.device, p.aid).then(function(res) {
					self.track(res);
					if (!res || !res.ok) {
						mf.notify(labels[action] + '失败：' + mf.errText(res), 'danger');
						return;
					}
					var msg = labels[action] + '成功';
					if (res.refresh_message)
						msg += '；' + res.refresh_message;
					mf.notify(msg);
					self.stage('刷新 Profile 列表', HOLD.list);
					return self.doProfiles();
				});
			});
		});
	},

	onNotif: function(action, seq) {
		var self = this;
		var p = this.params();
		var needsConfirm = action === 'remove' || action === 'process_all';
		var pre = Promise.resolve(true);
		if (action === 'remove') {
			pre = mf.confirm({
				title: '移除通知',
				body: '移除后该通知不会再上报给运营商（序号 ' + seq + '）。通常建议先「上报」。',
				ok: '移除',
				danger: true
			});
		} else if (action === 'process_all') {
			pre = mf.confirm({
				title: '全部上报并清理',
				body: '将逐条把通知上报到对应运营商服务器，成功后从芯片中清理。需要 R2S 能访问外网（可在高级配置中设置代理）。',
				ok: '开始上报'
			});
		}
		return pre.then(function(yes) {
			if (needsConfirm)
				self.openNotifsModal(true);
			if (!yes)
				return;
			var labels = { process: '上报通知', process_all: '上报全部通知', remove: '移除通知' };
			return self.lpacOp(labels[action], HOLD.notif, function() {
				var seqNum = (seq === undefined || seq === null) ? undefined : parseInt(seq, 10);
				return callNotifications(action, seqNum, p.device, p.aid, p.proxy).then(function(res) {
					self.track(res);
					if (res && res.ok)
						mf.notify(labels[action] + '完成');
					else
						mf.notify(labels[action] + '失败：' + mf.errText(res), 'danger');
					if (res && res.timeout)
						return; /* lpac may still hold the port; don't queue another call */
					self.stage('刷新通知队列', HOLD.notif);
					return self.doNotifs();
				});
			});
		});
	},

	onDownload: function() {
		var self = this;
		var draft = this._dlDraft || {};
		var code = (this._actInput ? this._actInput.value : (draft.code || '')).trim();
		var parsed = parseActivation(code);
		if (!parsed || !parsed.ok) {
			mf.notify('请先填写完整的激活码：LPA:1$SM-DP+地址$MatchingID', 'warning');
			if (this._actInput)
				this._actInput.focus();
			return Promise.resolve();
		}
		var cc = (this._ccInput ? this._ccInput.value : (draft.cc || '')).trim();
		var imei = (this._imeiInput ? this._imeiInput.value : (draft.imei || '')).trim();
		if (parsed.cc_required && !cc) {
			if (this._ccInput)
				this._ccInput.focus();
			mf.notify('该激活码要求填写确认码（Confirmation Code）', 'warning');
			return Promise.resolve();
		}
		if (imei && !/^\d{14,16}$/.test(imei)) {
			mf.notify('IMEI 应为 15 位数字', 'warning');
			if (this._imeiInput)
				this._imeiInput.focus();
			return Promise.resolve();
		}
		var p = this.params();
		var oneOffProxy = (this._dlProxyInput ? this._dlProxyInput.value : (draft.proxy || '')).trim();

		return this.lpacOp('下载 eSIM Profile', HOLD.download, function() {
			var started = Date.now();
			self._dl = { running: true, elapsed: 0 };
			self.paintDownload();
			var timer = window.setInterval(function() {
				if (self._dl && self._dl.running) {
					self._dl.elapsed = Math.round((Date.now() - started) / 1000);
					self.paintDownload();
				}
			}, 1000);
			return callDownload(code, '', '', cc, imei, p.device, p.aid, oneOffProxy || p.proxy).then(function(res) {
				self.track(res);
				window.clearInterval(timer);
				self._dl = { running: false, res: res, elapsed: Math.round((Date.now() - started) / 1000) };
				if (res && res.ok) {
					mf.notify('eSIM Profile 下载成功');
					self._dlDraft = { code: '', cc: '', imei: '', proxy: '' };
					if (self._actInput && self._actInput.isConnected) {
						self._actInput.value = '';
						if (self._ccInput) self._ccInput.value = '';
						self.paintParse();
					}
					self.paintDownload();
					self.stage('刷新 Profile 列表', HOLD.list);
					return self.doProfiles();
				}
				self.paintDownload();
			});
		});
	},

	/* ---------------- QR decoding & drag-box crop ---------------- */

	applyQrResult: function(val, sourceLabel) {
		if (!val)
			return false;
		if (!/^lpa:/i.test(val) && !(parseActivation(val) || {}).ok) {
			mf.notify('二维码内容不是 eSIM 激活码：' + val.substring(0, 60), 'warning');
			return false;
		}
		if (!this._dlDraft)
			this._dlDraft = { code: '', cc: '', imei: '', proxy: '' };
		this._dlDraft.code = val;
		if (this._actInput && this._actInput.isConnected)
			this._actInput.value = val;
		this.paintParse();
		mf.notify(sourceLabel || '已从二维码读取激活码');
		return true;
	},

	updateRecropBtn: function() {
		if (this._recropBtn && this._recropBtn.isConnected)
			this._recropBtn.style.display = this._lastQrCanvas ? '' : 'none';
	},

	openCropOverlay: function(sourceCanvas, titleText) {
		var self = this;
		if (!sourceCanvas)
			return;
		this._lastQrCanvas = sourceCanvas;
		this.updateRecropBtn();

		var existing = document.querySelector('.mf-crop-overlay');
		if (existing && existing.parentNode)
			existing.parentNode.removeChild(existing);

		var msgEl = el('span', { 'class': 'mf-crop-bar-msg' }, titleText || '按住鼠标拖动框选二维码，松手自动识别 · Esc 取消');
		var fullBtn = el('button', { 'type': 'button', 'class': 'mf-crop-bar-btn is-primary' }, '识别整图');
		var closeBtn = el('button', { 'type': 'button', 'class': 'mf-crop-bar-btn' }, '取消');
		var bar = el('div', { 'class': 'mf-crop-bar' }, [msgEl, fullBtn, closeBtn]);

		var viewCanvas = document.createElement('canvas');
		viewCanvas.width = sourceCanvas.width;
		viewCanvas.height = sourceCanvas.height;
		viewCanvas.getContext('2d').drawImage(sourceCanvas, 0, 0);

		var sizeBadge = el('span', { 'class': 'mf-crop-size' }, '');
		var rectEl = el('div', { 'class': 'mf-crop-rect' }, [sizeBadge]);
		var stage = el('div', { 'class': 'mf-crop-stage' }, [viewCanvas, rectEl]);
		var overlay = el('div', { 'class': 'mf-crop-overlay' }, [bar, stage]);

		var dragging = false;
		var startX = 0, startY = 0;
		var curX = 0, curY = 0;
		var busy = false;

		var cleanup = function() {
			document.removeEventListener('keydown', onKeyDown);
			if (overlay.parentNode)
				overlay.parentNode.removeChild(overlay);
		};
		var onKeyDown = function(ev) {
			if (ev.key === 'Escape') {
				ev.preventDefault();
				cleanup();
			}
		};
		document.addEventListener('keydown', onKeyDown);
		closeBtn.addEventListener('click', cleanup);

		var runDecode = function(targetCanvas, okMsg, failMsg) {
			if (busy)
				return;
			busy = true;
			dom.content(msgEl, [el('span', { 'class': 'mf-spin' }), ' 正在识别二维码…']);
			decodeCanvasQr(targetCanvas).then(function(val) {
				busy = false;
				if (self.applyQrResult(val, okMsg)) {
					cleanup();
					return;
				}
				if (!val)
					mf.notify(failMsg || '框选区域未识别到二维码，请把二维码四周留一点白边后重新拉框', 'warning');
				dom.content(msgEl, titleText || '按住鼠标拖动框选二维码，松手自动识别 · Esc 取消');
				rectEl.style.display = 'none';
			}).catch(function(err) {
				busy = false;
				mf.notify('二维码识别失败：' + ((err && err.message) || err), 'warning');
				dom.content(msgEl, titleText || '按住鼠标拖动框选二维码，松手自动识别 · Esc 取消');
				rectEl.style.display = 'none';
			});
		};

		fullBtn.addEventListener('click', function() {
			runDecode(sourceCanvas, '已从整图读取激活码', '整图未识别到二维码，请用鼠标拖框精准选中二维码区域');
		});

		var clampPt = function(ev) {
			var r = viewCanvas.getBoundingClientRect();
			var x = Math.max(0, Math.min(r.width, ev.clientX - r.left));
			var y = Math.max(0, Math.min(r.height, ev.clientY - r.top));
			return { x: x, y: y, r: r };
		};

		var paintRect = function(r) {
			var left = Math.min(startX, curX);
			var top = Math.min(startY, curY);
			var w = Math.abs(curX - startX);
			var h = Math.abs(curY - startY);
			rectEl.style.display = 'block';
			rectEl.style.left = left + 'px';
			rectEl.style.top = top + 'px';
			rectEl.style.width = w + 'px';
			rectEl.style.height = h + 'px';
			var scaleX = sourceCanvas.width / Math.max(1, r.width);
			var scaleY = sourceCanvas.height / Math.max(1, r.height);
			sizeBadge.textContent = Math.round(w * scaleX) + ' × ' + Math.round(h * scaleY);
		};

		stage.addEventListener('pointerdown', function(ev) {
			if (busy || ev.button !== 0)
				return;
			ev.preventDefault();
			var p = clampPt(ev);
			dragging = true;
			startX = curX = p.x;
			startY = curY = p.y;
			if (stage.setPointerCapture) {
				try { stage.setPointerCapture(ev.pointerId); } catch (e) {}
			}
			paintRect(p.r);
		});

		stage.addEventListener('pointermove', function(ev) {
			if (!dragging)
				return;
			var p = clampPt(ev);
			curX = p.x;
			curY = p.y;
			paintRect(p.r);
		});

		var finishDrag = function(ev) {
			if (!dragging)
				return;
			dragging = false;
			var p = clampPt(ev);
			curX = p.x;
			curY = p.y;
			var w = Math.abs(curX - startX);
			var h = Math.abs(curY - startY);
			if (w < 16 || h < 16) {
				rectEl.style.display = 'none';
				return;
			}
			var scaleX = sourceCanvas.width / Math.max(1, p.r.width);
			var scaleY = sourceCanvas.height / Math.max(1, p.r.height);
			var sx = Math.floor(Math.min(startX, curX) * scaleX);
			var sy = Math.floor(Math.min(startY, curY) * scaleY);
			var sw = Math.max(1, Math.ceil(w * scaleX));
			var sh = Math.max(1, Math.ceil(h * scaleY));
			/* Expand crop slightly to preserve QR quiet zone */
			var pad = Math.min(24, Math.round(Math.min(sw, sh) * 0.08));
			var rx = Math.max(0, sx - pad);
			var ry = Math.max(0, sy - pad);
			var rw = Math.min(sourceCanvas.width - rx, sw + (sx - rx) + pad);
			var rh = Math.min(sourceCanvas.height - ry, sh + (sy - ry) + pad);
			var crop = document.createElement('canvas');
			crop.width = rw;
			crop.height = rh;
			crop.getContext('2d').drawImage(sourceCanvas, rx, ry, rw, rh, 0, 0, rw, rh);
			runDecode(crop, '已从框选区域读取激活码', '框选区域未识别到二维码，请略放大范围（包含四周白边）重试');
		};

		stage.addEventListener('pointerup', finishDrag);
		stage.addEventListener('pointercancel', function() {
			dragging = false;
			rectEl.style.display = 'none';
		});

		document.body.appendChild(overlay);
	},

	startScreenCapture: function() {
		var self = this;
		if (!hasDisplayMedia()) {
			if (this._captureTipEl && this._captureTipEl.isConnected) {
				var mac = isMacOS();
				dom.content(this._captureTipEl, el('div', { 'class': 'mf-capture-tip' }, [
					el('div', {}, mac
						? ['浏览器仅允许在 HTTPS 下直接截屏。在普通 HTTP 页面请直接按 ', el('kbd', {}, '⌘'), '+', el('kbd', {}, '⌃'), '+', el('kbd', {}, '⇧'), '+', el('kbd', {}, '4'), ' 拉框截图到剪贴板，回到此处按 ', el('kbd', {}, '⌘'), '+', el('kbd', {}, 'V'), ' 即可自动识别（或自动弹出页内拉框裁剪）。']
						: ['浏览器仅允许在 HTTPS 下直接截屏。在普通 HTTP 页面请直接按 ', el('kbd', {}, 'Win'), '+', el('kbd', {}, 'Shift'), '+', el('kbd', {}, 'S'), ' 拉框截图到剪贴板，回到此处按 ', el('kbd', {}, 'Ctrl'), '+', el('kbd', {}, 'V'), ' 即可自动识别（或自动弹出页内拉框裁剪）。']),
					el('div', { 'class': 'mf-small mf-muted', 'style': 'margin-top:4px' },
						'如需网页一键直截屏幕：可在 Chrome 打开 chrome://flags/#unsafely-treat-insecure-origin-as-secure 添加 ' + window.location.origin + '，或启用 R2S HTTPS。')
				]));
			}
			mf.notify(isMacOS()
				? '请用 ⌘+⌃+⇧+4 拉框截图，回到页面直接 ⌘+V 粘贴识别'
				: '请用 Win+Shift+S 拉框截图，回到页面直接 Ctrl+V 粘贴识别', 'info');
			return;
		}
		if (this._dropHint && this._dropHint.isConnected)
			dom.content(this._dropHint, [el('span', { 'class': 'mf-spin' }), ' 请选择要截取的屏幕或窗口…']);
		navigator.mediaDevices.getDisplayMedia({
			video: { cursor: 'never' },
			audio: false
		}).then(function(stream) {
			var video = document.createElement('video');
			video.muted = true;
			video.playsInline = true;
			video.srcObject = stream;
			return new Promise(function(resolve, reject) {
				var done = false;
				var stopTracks = function() {
					try {
						stream.getTracks().forEach(function(t) { t.stop(); });
					} catch (e) {}
				};
				video.onloadedmetadata = function() {
					video.play().then(function() {
						window.setTimeout(function() {
							if (done)
								return;
							done = true;
							var w = video.videoWidth || 1280;
							var h = video.videoHeight || 720;
							var canvas = document.createElement('canvas');
							canvas.width = w;
							canvas.height = h;
							canvas.getContext('2d').drawImage(video, 0, 0, w, h);
							stopTracks();
							resolve(canvas);
						}, 180);
					}).catch(function(err) {
						stopTracks();
						reject(err);
					});
				};
				video.onerror = function() {
					stopTracks();
					reject(new Error('无法读取屏幕画面'));
				};
			});
		}).then(function(canvas) {
			self.paintDrop();
			self.openCropOverlay(canvas, '屏幕截图已捕获 — 按住鼠标拖动拉框选中二维码，松手即识别');
		}).catch(function(err) {
			self.paintDrop();
			if (err && (err.name === 'NotAllowedError' || err.name === 'AbortError'))
				return;
			mf.notify('截屏失败：' + ((err && err.message) || err), 'warning');
		});
	},

	decodeQr: function(file, forceCrop) {
		var self = this;
		if (!file || !/^image\//.test(file.type || '')) {
			mf.notify('请选择二维码图片文件', 'warning');
			return;
		}
		if (this._dropHint && this._dropHint.isConnected)
			dom.content(this._dropHint, [el('span', { 'class': 'mf-spin' }), ' 正在本地识别二维码…']);
		fileToCanvas(file).then(function(canvas) {
			self._lastQrCanvas = canvas;
			self.updateRecropBtn();
			if (forceCrop) {
				self.paintDrop();
				self.openCropOverlay(canvas, '按住鼠标拖动框选二维码，松手自动识别 · Esc 取消');
				return;
			}
			return decodeCanvasQr(canvas).then(function(val) {
				self.paintDrop();
				if (val) {
					self.applyQrResult(val, '已从二维码读取激活码');
				} else {
					/* Full-image scan missed (e.g. small QR in a full screenshot): open drag-box cropper! */
					self.openCropOverlay(canvas, '整图未直接扫出 — 请按住鼠标拉框精准选中二维码区域');
				}
			});
		}).catch(function(err) {
			self.paintDrop();
			mf.notify('二维码识别失败：' + ((err && err.message) || err), 'warning');
		});
	},

	/* ---------------- Modals ---------------- */

	openConfigModal: function() {
		var self = this;
		var st = this._st || {};

		var aidInput = el('input', {
			'type': 'text',
			'class': 'cbi-input-text mf-input mf-mono',
			'value': st.custom_aid || '',
			'placeholder': '留空使用默认 ' + (st.default_aid || 'A0000005591010FFFFFFFF8900000100'),
			'spellcheck': 'false'
		});
		var proxyInput = el('input', {
			'type': 'text',
			'class': 'cbi-input-text mf-input',
			'value': st.proxy || '',
			'placeholder': 'http://127.0.0.1:7890 或 socks5h://127.0.0.1:1080（可选）',
			'spellcheck': 'false'
		});
		var autoRefresh = st.auto_refresh !== false;
		var autoToggle = mf.toggle(autoRefresh, function(on) { autoRefresh = !!on; return true; }, '切换 Profile 后自动刷新基带 (AT+CFUN)');

		var cancelBtn = el('button', { 'type': 'button', 'class': 'btn cbi-button cbi-button-neutral mf-btn' }, '取消');
		cancelBtn.addEventListener('click', function() { ui.hideModal(); });

		var saveBtn = mf.btn('保存配置', {
			kind: 'save',
			click: function() {
				return self.saveConfig({
					at_device: (self._devSelect && self._devSelect.value) || st.at_device || '/dev/ttyUSB0',
					custom_aid: (aidInput.value || '').trim(),
					proxy: (proxyInput.value || '').trim(),
					auto_refresh: autoRefresh
				}).then(function(ok) {
					if (ok) {
						ui.hideModal();
						mf.notify('eSIM 配置已保存');
					}
				});
			}
		});

		ui.showModal('eSIM 高级配置', [
			mf.modalWrap([
				el('div', { 'class': 'mf-modal-body' }, [
					el('div', { 'class': 'mf-field' }, [
						el('label', {}, '自定义 ISD-R AID'),
						aidInput,
						el('span', { 'class': 'mf-hint' }, '仅部分非标准 eSIM 卡需要；保存后点「读取芯片 & 列表」即可生效。')
					]),
					el('div', { 'class': 'mf-field' }, [
						el('label', {}, '下载 / 上报代理'),
						proxyInput,
						el('span', { 'class': 'mf-hint' }, '访问境外 SM-DP+ 服务器时使用；支持 http:// 与 socks5h://，若已开透明代理可留空。')
					]),
					el('div', { 'style': 'padding-top:4px' }, autoToggle)
				]),
				el('div', { 'class': 'right mf-modal-actions' }, [cancelBtn, saveBtn])
			])
		]);
	},

	openDownloadModal: function() {
		var self = this;
		var lpacOk = !!(this._st && this._st.lpac_installed);
		if (!this._dlDraft)
			this._dlDraft = { code: '', cc: '', imei: '', proxy: '' };
		var draft = this._dlDraft;

		this._actInput = el('textarea', {
			'class': 'cbi-input-textarea mf-textarea is-mono',
			'rows': '2',
			'placeholder': 'LPA:1$rsp.example.com$XXXX-XXXX-XXXX-XXXX',
			'spellcheck': 'false',
			'style': 'min-height:64px'
		});
		this._actInput.value = draft.code || '';
		this._actInput.addEventListener('input', function() {
			draft.code = self._actInput.value;
			self.paintParse();
		});
		this._parseEl = el('div', {});

		this._ccInput = el('input', { 'type': 'text', 'class': 'cbi-input-text mf-input', 'value': draft.cc || '', 'placeholder': '运营商要求时填写', 'autocomplete': 'off' });
		this._imeiInput = el('input', { 'type': 'text', 'class': 'cbi-input-text mf-input mf-mono', 'value': draft.imei || '', 'placeholder': '留空使用棒子 IMEI', 'inputmode': 'numeric' });
		this._dlProxyInput = el('input', { 'type': 'text', 'class': 'cbi-input-text mf-input', 'value': draft.proxy || '', 'placeholder': '留空使用高级配置代理' });
		this._ccInput.addEventListener('input', function() { draft.cc = self._ccInput.value; });
		this._imeiInput.addEventListener('input', function() { draft.imei = self._imeiInput.value; });
		this._dlProxyInput.addEventListener('input', function() { draft.proxy = self._dlProxyInput.value; });

		var fileInput = el('input', { 'type': 'file', 'accept': 'image/*', 'class': 'mf-drop-file' });
		fileInput.addEventListener('click', function(ev) { ev.stopPropagation(); });
		fileInput.addEventListener('change', function() {
			if (fileInput.files && fileInput.files[0])
				self.decodeQr(fileInput.files[0], false);
			fileInput.value = '';
		});
		var cropFileInput = el('input', { 'type': 'file', 'accept': 'image/*', 'class': 'mf-drop-file' });
		cropFileInput.addEventListener('click', function(ev) { ev.stopPropagation(); });
		cropFileInput.addEventListener('change', function() {
			if (cropFileInput.files && cropFileInput.files[0])
				self.decodeQr(cropFileInput.files[0], true);
			cropFileInput.value = '';
		});
		this._dropHint = el('span', { 'class': 'mf-small' });
		this._drop = el('div', { 'class': 'mf-drop', 'tabindex': '0', 'role': 'button', 'aria-label': '上传或粘贴 eSIM 二维码图片' }, [
			el('span', { 'class': 'mf-drop-ico' }, '▦'),
			this._dropHint,
			fileInput,
			cropFileInput
		]);
		this._drop.addEventListener('click', function() { fileInput.click(); });
		this._drop.addEventListener('keydown', function(ev) {
			if (ev.key === 'Enter' || ev.key === ' ') {
				ev.preventDefault();
				fileInput.click();
			}
		});
		this._drop.addEventListener('dragover', function(ev) { ev.preventDefault(); self._drop.classList.add('is-over'); });
		this._drop.addEventListener('dragleave', function() { self._drop.classList.remove('is-over'); });
		this._drop.addEventListener('drop', function(ev) {
			ev.preventDefault();
			self._drop.classList.remove('is-over');
			var f = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0];
			if (f)
				self.decodeQr(f, false);
		});

		var captureBtn = el('button', { 'type': 'button', 'class': 'btn cbi-button cbi-button-action mf-btn mf-btn-sm' },
			hasDisplayMedia() ? '✂ 截屏拉框扫码' : '✂ 拉框截图扫码');
		captureBtn.addEventListener('click', function() { self.startScreenCapture(); });

		var pickCropBtn = el('button', { 'type': 'button', 'class': 'btn cbi-button cbi-button-neutral mf-btn mf-btn-sm' }, '⛶ 选图拉框识别');
		pickCropBtn.addEventListener('click', function() { cropFileInput.click(); });

		this._recropBtn = el('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-neutral mf-btn mf-btn-sm',
			'style': this._lastQrCanvas ? '' : 'display:none'
		}, '↻ 重新拉框上次图片');
		this._recropBtn.addEventListener('click', function() {
			if (self._lastQrCanvas)
				self.openCropOverlay(self._lastQrCanvas, '按住鼠标拖动框选二维码，松手自动识别 · Esc 取消');
		});

		this._captureTipEl = el('div', {});
		var qrTools = el('div', { 'class': 'mf-drop-bar' }, [captureBtn, pickCropBtn, this._recropBtn]);

		if (this._docPasteHandler) {
			document.removeEventListener('paste', this._docPasteHandler);
			this._docPasteHandler = null;
		}
		var onDocPaste = function(ev) {
			if (!self._drop || !self._drop.isConnected) {
				document.removeEventListener('paste', onDocPaste);
				if (self._docPasteHandler === onDocPaste)
					self._docPasteHandler = null;
				return;
			}
			var items = (ev.clipboardData && ev.clipboardData.items) || [];
			for (var i = 0; i < items.length; i++) {
				if (items[i].kind === 'file' && /^image\//.test(items[i].type)) {
					ev.preventDefault();
					self.decodeQr(items[i].getAsFile(), false);
					return;
				}
			}
		};
		this._docPasteHandler = onDocPaste;
		document.addEventListener('paste', onDocPaste);

		this._dlStatusEl = el('div', {});
		this._dlStartBtn = mf.btn('开始下载', {
			kind: 'apply',
			disabled: !lpacOk || !!(this._dl && this._dl.running),
			click: function() { return self.onDownload(); }
		});
		this._dlCloseBtn = el('button', { 'type': 'button', 'class': 'btn cbi-button cbi-button-neutral mf-btn' },
			(this._dl && this._dl.running) ? '后台继续' : '关闭');
		this._dlCloseBtn.addEventListener('click', function() { ui.hideModal(); });

		ui.showModal('空中写新 eSIM（下载 Profile）', [
			mf.modalWrap([
				el('div', { 'class': 'mf-modal-body' }, [
					el('div', { 'class': 'mf-field' }, [
						el('label', {}, '激活码 (LPA)'),
						this._actInput,
						this._parseEl
					]),
					el('div', { 'class': 'mf-field' }, [
						el('label', {}, '或识别二维码（支持 HTTP 本地离线识别与拉框裁剪）'),
						this._drop,
						qrTools,
						this._captureTipEl
					]),
					el('div', { 'class': 'mf-fields' }, [
						el('div', { 'class': 'mf-field' }, [el('label', {}, 'Confirmation Code（可选）'), this._ccInput]),
						el('div', { 'class': 'mf-field' }, [el('label', {}, '自定义 IMEI（可选）'), this._imeiInput]),
						el('div', { 'class': 'mf-field' }, [el('label', {}, '本次下载代理（可选）'), this._dlProxyInput])
					]),
					this._dlStatusEl,
					el('div', { 'class': 'mf-small mf-muted' }, '下载的 Profile 默认为停用状态，不会影响当前号码。')
				]),
				el('div', { 'class': 'right mf-modal-actions' }, [this._dlCloseBtn, this._dlStartBtn])
			])
		]);

		this.paintParse();
		this.paintDrop();
		this.paintDownload();

		window.setTimeout(function() {
			if (self._actInput && self._actInput.isConnected && !(self._dl && self._dl.running))
				self._actInput.focus();
		}, 30);
	},

	openNotifsModal: function(skipAutoFetch) {
		var self = this;
		var lpacOk = !!(this._st && this._st.lpac_installed);

		this._notifBody = el('div', {});
		this._notifCount = el('span', {});

		var closeBtn = el('button', { 'type': 'button', 'class': 'btn cbi-button cbi-button-neutral mf-btn' }, '关闭');
		closeBtn.addEventListener('click', function() { ui.hideModal(); });

		ui.showModal('运营商通知队列 (Notifications)', [
			mf.modalWrap([
				el('div', { 'class': 'mf-modal-body' }, [
					el('div', { 'class': 'mf-small mf-muted' }, '下载 / 启用 / 删除 Profile 后芯片会生成通知，上报给运营商后即可清理；部分运营商依赖它完成激活。'),
					el('div', { 'class': 'mf-row-between' }, [
						this._notifCount,
						el('div', { 'class': 'mf-row' }, [
							mf.btn('刷新', { kind: 'neutral', small: true, disabled: !lpacOk, click: function() { return self.lpacOp('读取通知队列', HOLD.notif, function() { return self.doNotifs(); }); } }),
							mf.btn('全部上报并清理', { kind: 'action', small: true, disabled: !lpacOk, click: function() { return self.onNotif('process_all'); } })
						])
					]),
					this._notifBody
				]),
				el('div', { 'class': 'right mf-modal-actions' }, [closeBtn])
			])
		]);

		this.paintNotifs();
		if (!skipAutoFetch && !this._notifs && lpacOk && !this._lock && !readBusy()) {
			this.lpacOp('读取通知队列', HOLD.notif, function() { return self.doNotifs(); });
		}
	},

	/* ---------------- painters ---------------- */

	paintChip: function() {
		var c = this._chip;
		var body;
		if (!c) {
			body = mf.empty('🔍', '尚未读取芯片', '点击「读取芯片 & 列表」通过 lpac 读取 eUICC 信息。');
		} else if (c.loading) {
			body = el('div', {}, [el('div', { 'class': 'mf-row mf-small mf-muted' }, [el('span', { 'class': 'mf-spin' }), '正在通过 AT 串口读取 eUICC，通常需要 3~10 秒…']), mf.skeleton(4)]);
		} else if (!c.ok && isSimMissing(c)) {
			body = mf.empty('💳', '未检测到可管理的 eSIM 卡', mf.errText(c), el('ul', {}, [
				el('li', {}, 'MF833U1 使用 Micro-SIM 卡槽，请插入 520eSIM / 9eSIM / ESTKme 等实体 eSIM 卡（Nano 卡请配卡套）。'),
				el('li', {}, '普通运营商 SIM 卡没有 eUICC 芯片，无法写入 eSIM Profile。'),
				el('li', {}, '插卡后点击「刷新基带」或重启棒子，再点击「读取芯片 & 列表」。'),
				el('li', {}, '非标准卡可在右上角「⚙ 高级配置」中填写自定义 ISD-R AID 后重试。')
			]));
		} else if (!c.ok) {
			body = el('div', {}, [
				mf.banner(c.timeout ? 'warn' : 'err', c.timeout ? 'lpac 响应超时' : '读取芯片失败', mf.errText(c)),
				c.timeout ? el('div', { 'class': 'mf-small mf-muted' }, '可能原因：串口被其他程序占用、卡片响应慢，或 rpcd 执行超时。页面已对串口短暂加锁，倒计时结束后可重试或切换 AT 串口。') : null
			]);
		} else {
			body = el('div', {}, [
				el('div', { 'class': 'mf-eid' }, [
					el('span', { 'class': 'mf-small mf-muted' }, 'EID'),
					el('span', { 'class': 'mf-eid-v' }, mf.str(c.eid, '—')),
					c.eid ? mf.copyBtn(c.eid) : null
				]),
				el('div', { 'class': 'mf-stats' }, [
					el('div', { 'class': 'mf-stat' }, [el('span', {}, '剩余 NVRAM'), el('b', {}, kb(c.free_nvram_bytes))]),
					el('div', { 'class': 'mf-stat' }, [el('span', {}, '剩余 RAM'), el('b', {}, kb(c.free_ram_bytes))]),
					el('div', { 'class': 'mf-stat' }, [el('span', {}, '已装应用'), el('b', {}, mf.str(c.installed_apps, '—'))]),
					el('div', { 'class': 'mf-stat' }, [el('span', {}, 'Profile 版本'), el('b', {}, mf.str(c.profile_version, '—'))]),
					el('div', { 'class': 'mf-stat' }, [el('span', {}, 'SVN'), el('b', {}, mf.str(c.svn, '—'))])
				]),
				el('div', { 'class': 'mf-mt' }, mf.kv([
					['默认 SM-DP+', c.default_smdp ? el('span', { 'class': 'mf-mono mf-break' }, c.default_smdp) : null],
					['SAS 认证', c.sas_accreditation ? el('span', { 'class': 'mf-mono' }, c.sas_accreditation) : null]
				]))
			]);
		}
		dom.content(this._chipEl, mf.card('eUICC 芯片信息', {
			icon: '🧩',
			large: true,
			actions: c && c.ok ? [mf.pill('芯片正常', 'ok')] : null
		}, body));
	},

	paintProfiles: function() {
		var self = this;
		var r = this._profiles;
		var body;
		var count = null;
		if (!r) {
			body = mf.empty('📇', '暂无 Profile 数据', '读取芯片成功后会自动列出已安装的 eSIM 号码。');
		} else if (r.loading) {
			body = mf.skeleton(3);
		} else if (!r.ok) {
			body = mf.banner(r.timeout ? 'warn' : 'err', r.timeout ? '读取 Profile 列表超时' : '读取 Profile 列表失败', mf.errText(r));
		} else if (!(r.profiles || []).length) {
			count = 0;
			body = mf.empty('✨', '芯片内还没有 Profile', '点击右上角「+ 写入新 eSIM」，粘贴运营商提供的激活码即可下载。');
		} else {
			count = r.profiles.length;
			body = el('div', { 'class': 'mf-profiles' }, r.profiles.map(function(p) {
				var enabled = String(p.state).toLowerCase() === 'enabled' || String(p.state) === '1';
				var heading = [p.provider, p.name].filter(function(x) { return !!x; });
				var cls = String(p.profile_class || '').toLowerCase();
				return el('div', { 'class': 'mf-profile' + (enabled ? ' is-enabled' : '') }, [
					el('div', { 'class': 'mf-row' }, [
						mf.pill(enabled ? '● 已启用' : '已停用', enabled ? 'ok' : 'muted'),
						cls && cls !== 'operational' ? mf.pill(cls === 'test' ? '测试 Profile' : (cls === 'provisioning' ? '预配置' : cls), 'violet') : null
					]),
					el('div', {}, [
						el('div', { 'class': 'mf-profile-name' }, heading.length ? heading.join(' · ') : '未命名 Profile'),
						p.nickname ? el('div', { 'class': 'mf-small', 'style': 'margin-top:2px' }, [el('span', { 'class': 'mf-muted' }, '备注 '), p.nickname]) : null
					]),
					el('div', { 'class': 'mf-row' }, [
						el('span', { 'class': 'mf-small mf-muted' }, 'ICCID'),
						el('span', { 'class': 'mf-mono mf-small mf-break' }, mf.str(p.iccid, '—')),
						p.iccid ? mf.copyBtn(p.iccid) : null
					]),
					el('div', { 'class': 'mf-profile-actions' }, [
						enabled
							? mf.btn('停用', { kind: 'neutral', small: true, click: function() { return self.onProfileAction('disable', p); } })
							: mf.btn('启用并切卡', { kind: 'apply', small: true, click: function() { return self.onProfileAction('enable', p); } }),
						mf.btn('改备注', { kind: 'neutral', small: true, click: function() { return self.onProfileAction('nickname', p); } }),
						mf.btn('删除', {
							kind: 'negative',
							small: true,
							disabled: enabled,
							title: enabled ? '请先停用该 Profile 再删除' : '永久删除',
							click: function() { return self.onProfileAction('delete', p); }
						})
					])
				]);
			}));
		}
		var refresh = el('button', { 'type': 'button', 'class': 'mf-iconbtn' }, '刷新列表');
		refresh.addEventListener('click', function() {
			self.lpacOp('读取 Profile 列表', HOLD.list, function() { return self.doProfiles(); });
		});
		dom.content(this._profilesEl, mf.card('eSIM Profile 列表', {
			icon: '📇',
			iconTone: 'ok',
			large: true,
			actions: [count !== null ? mf.pill(count + ' 个', 'muted') : null, refresh]
		}, body));
	},

	paintParse: function() {
		if (!this._parseEl || !this._parseEl.isConnected)
			return;
		var val = this._actInput ? this._actInput.value : '';
		var parsed = parseActivation(val);
		if (!parsed) {
			dom.content(this._parseEl, el('div', { 'class': 'mf-small mf-muted' }, '格式：LPA:1$SM-DP+地址$MatchingID（运营商邮件 / 二维码中提供）'));
			return;
		}
		if (!parsed.ok) {
			dom.content(this._parseEl, mf.banner('warn', '无法识别激活码', '请确认以 LPA:1$ 开头，并以 $ 分隔 SM-DP+ 地址与 MatchingID。'));
			return;
		}
		dom.content(this._parseEl, el('div', { 'class': 'mf-parse' }, [
			el('span', {}, 'SM-DP+'), el('span', {}, parsed.smdp || '—'),
			el('span', {}, 'MatchingID'), el('span', {}, parsed.matching_id || '（空）'),
			el('span', {}, '确认码'), el('span', {}, parsed.cc_required ? '需要，请在下方填写 Confirmation Code' : '不需要')
		]));
	},

	paintDrop: function() {
		if (!this._drop || !this._drop.isConnected || !this._dropHint)
			return;
		this._drop.classList.remove('is-disabled');
		var pasteKey = isMacOS() ? '⌘+V' : 'Ctrl+V';
		dom.content(this._dropHint, '点击选择二维码图片 / 拖入图片 / 直接按 ' + pasteKey + ' 粘贴截图（整图未扫出时自动进入拉框裁剪）');
	},

	paintDownload: function() {
		var self = this;
		var d = this._dl;

		if (this._dlBannerEl) {
			if (d && d.running) {
				var openBtn = el('button', { 'type': 'button', 'class': 'mf-iconbtn' }, '查看进度');
				openBtn.addEventListener('click', function() { self.openDownloadModal(); });
				dom.content(this._dlBannerEl, mf.banner('info', '正在后台下载并写入 eSIM Profile（已用时 ' + d.elapsed + ' 秒）',
					el('div', { 'class': 'mf-stack', 'style': 'gap:6px;margin-top:4px' }, [
						el('div', { 'class': 'mf-progress' }),
						el('div', { 'class': 'mf-row-between' }, [
							el('span', { 'class': 'mf-small mf-muted' }, '请勿拔出棒子或刷新页面，完成后将自动更新下方 Profile 列表。'),
							openBtn
						])
					])));
			} else {
				dom.content(this._dlBannerEl, null);
			}
		}

		if (this._dlStartBtn && this._dlStartBtn.isConnected)
			this._dlStartBtn.disabled = !(this._st && this._st.lpac_installed) || !!(d && d.running);
		if (this._dlCloseBtn && this._dlCloseBtn.isConnected)
			this._dlCloseBtn.textContent = (d && d.running) ? '后台继续' : '关闭';

		if (!this._dlStatusEl || !this._dlStatusEl.isConnected)
			return;

		if (!d) {
			dom.content(this._dlStatusEl, null);
			return;
		}
		if (d.running) {
			dom.content(this._dlStatusEl, el('div', { 'class': 'mf-stack', 'style': 'gap:8px' }, [
				el('div', { 'class': 'mf-row' }, [
					el('span', { 'class': 'mf-spin' }),
					el('b', {}, '正在从 SM-DP+ 下载并写入 Profile…'),
					el('span', { 'class': 'mf-muted mf-num' }, d.elapsed + ' 秒')
				]),
				el('div', { 'class': 'mf-progress' }),
				el('div', { 'class': 'mf-small mf-muted' }, '通常需要 30~90 秒。请勿拔出棒子或关闭页面；R2S 需能访问运营商服务器。')
			]));
			return;
		}
		var res = d.res || {};
		if (res.ok) {
			dom.content(this._dlStatusEl, mf.banner('ok', '下载完成（用时 ' + d.elapsed + ' 秒）',
				'新 Profile 已写入芯片，默认处于停用状态；关闭本弹窗后在 Profile 列表中点击「启用并切卡」即可使用。'));
			return;
		}
		var extra = res.stderr || (res.data !== undefined && res.data !== null ? shortJson(res.data) : '') || res.raw || '';
		dom.content(this._dlStatusEl, el('div', {}, [
			mf.banner(res.timeout ? 'warn' : 'err', res.timeout ? '下载请求超时（' + d.elapsed + ' 秒）' : '下载失败', [
				el('div', {}, mf.errText(res)),
				res.timeout ? el('div', { 'class': 'mf-small', 'style': 'margin-top:4px' }, '下载可能仍在棒子上进行。页面已对串口加锁，倒计时结束后再点击 Profile 列表的「刷新列表」确认结果，切勿重复下载。') : null
			]),
			extra ? el('pre', { 'class': 'mf-pre', 'style': 'margin-top:8px' }, String(extra)) : null
		]));
	},

	paintNotifs: function() {
		if (!this._notifBody || !this._notifBody.isConnected)
			return;
		var self = this;
		var r = this._notifs;
		var body;
		if (!r) {
			body = el('div', { 'class': 'mf-small mf-muted', 'style': 'padding:8px 0' }, '点击「刷新」读取芯片中的待上报通知。');
		} else if (r.loading) {
			body = mf.skeleton(2);
		} else if (!r.ok) {
			body = mf.banner(r.timeout ? 'warn' : 'err', '读取通知失败', mf.errText(r));
		} else {
			var list = Array.isArray(r.data) ? r.data : [];
			if (!list.length) {
				body = el('div', { 'class': 'mf-small mf-muted', 'style': 'padding:8px 0' }, '✓ 没有待上报的通知');
			} else {
				body = el('div', { 'class': 'mf-list' }, list.map(function(n) {
					if (!mf.isObj(n))
						return el('div', { 'class': 'mf-list-item mf-mono mf-small' }, String(n));
					var seq = n.seqNumber !== undefined ? n.seqNumber : n.seq_number;
					var op = OP_LABELS[String(n.profileManagementOperation || '').toLowerCase()];
					return el('div', { 'class': 'mf-list-item' }, [
						el('div', { 'class': 'mf-stack', 'style': 'gap:2px;min-width:0' }, [
							el('div', { 'class': 'mf-row' }, [
								el('span', { 'class': 'mf-mono mf-strong' }, '#' + mf.str(seq, '?')),
								op ? mf.pill(op[0], op[1]) : (n.profileManagementOperation ? mf.pill(String(n.profileManagementOperation), 'muted') : null),
								n.iccid ? el('span', { 'class': 'mf-mono mf-small mf-break' }, n.iccid) : null
							]),
							n.notificationAddress ? el('span', { 'class': 'mf-small mf-muted mf-break' }, '→ ' + n.notificationAddress) : null
						]),
						seq !== undefined && seq !== null ? el('div', { 'class': 'mf-row' }, [
							mf.btn('上报', { kind: 'action', small: true, click: function() { return self.onNotif('process', seq); } }),
							mf.btn('移除', { kind: 'negative', small: true, click: function() { return self.onNotif('remove', seq); } })
						]) : null
					]);
				}));
			}
		}
		dom.content(this._notifBody, body);
		if (this._notifCount && this._notifCount.isConnected)
			dom.content(this._notifCount, r && r.ok && Array.isArray(r.data) ? mf.pill('共 ' + r.data.length + ' 条', r.data.length ? 'warn' : 'muted') : null);
	},

	/* ---------------- render ---------------- */

	render: function(st) {
		var self = this;
		st = st || {};
		this._st = st;
		var lpacOk = !!st.lpac_installed;
		var devs = st.at_devices || [];

		/* --- header --- */
		var devOptions = devs.length ? devs : [st.at_device || '/dev/ttyUSB0'];
		this._devSelect = el('select', { 'class': 'cbi-input-select', 'style': 'width:auto;margin:0' }, devOptions.map(function(d) {
			return el('option', { 'value': d, 'selected': d === st.at_device ? '' : null }, d);
		}));
		this._devSelect.addEventListener('change', function() {
			var dev = self._devSelect.value;
			self.saveConfig({
				at_device: dev,
				custom_aid: (self._st && self._st.custom_aid) || '',
				proxy: (self._st && self._st.proxy) || '',
				auto_refresh: !self._st || self._st.auto_refresh !== false
			}).then(function(ok) {
				if (ok)
					mf.notify('AT 串口已切换为 ' + dev);
			});
		});

		this._lockEl = el('span', {});

		var lpacPill = lpacOk
			? mf.pill('lpac ' + (st.lpac_version && String(st.lpac_version).length < 24 ? st.lpac_version : '已安装'), 'ok')
			: mf.pill('未安装 lpac', 'err');

		var writeBtn = el('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-apply mf-btn',
			'disabled': !lpacOk ? '' : null
		}, '+ 写入新 eSIM');
		writeBtn.addEventListener('click', function() { self.openDownloadModal(); });

		var notifBtn = el('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-neutral mf-btn',
			'disabled': !lpacOk ? '' : null
		}, '通知队列');
		notifBtn.addEventListener('click', function() { self.openNotifsModal(); });

		var cfgBtn = el('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-neutral mf-btn'
		}, '⚙ 高级配置');
		cfgBtn.addEventListener('click', function() { self.openConfigModal(); });

		var hero = el('div', { 'class': 'mf-hero' }, [
			el('div', { 'class': 'mf-hero-main' }, [
				el('h2', { 'class': 'mf-hero-title' }, ['eSIM 管理', lpacPill]),
				el('div', { 'class': 'mf-hero-sub' }, [
					el('span', { 'class': 'mf-muted' }, 'AT 串口'),
					this._devSelect,
					devs.length ? null : mf.pill('未发现 ttyUSB', 'warn'),
					this._lockEl
				])
			]),
			el('div', { 'class': 'mf-hero-actions' }, [
				writeBtn,
				mf.btn('读取芯片 & 列表', { kind: 'action', disabled: !lpacOk, click: function() { return self.readAll(); } }),
				notifBtn,
				cfgBtn,
				mf.btn('刷新基带', { kind: 'neutral', disabled: !devs.length, title: '通过 AT+CFUN=0 → 1 刷新基带', click: function() { return self.onRefreshModem(); } })
			])
		]);

		this._dlBannerEl = el('div', {});
		this._chipEl = el('div', {});
		this._profilesEl = el('div', {});

		var alerts = [];
		if (!lpacOk)
			alerts.push(mf.banner('err', '未安装 lpac', '请先在 R2S 上安装 lpac：apk add lpac（ImmortalWrt 25.12）或 opkg install lpac，然后刷新本页。'));
		else if (!devs.length)
			alerts.push(mf.banner('warn', '未发现 AT 串口', '没有找到 /dev/ttyUSB*。请确认 MF833U1 已插入 R2S，且已安装 kmod-usb-serial-option。'));
		if (st.ok === false && st.error)
			alerts.push(mf.banner('err', '读取 eSIM 状态失败', mf.errText(st)));

		var rootEl = mf.root('mf-esim', [
			hero,
			alerts,
			this._dlBannerEl,
			this._chipEl,
			el('div', { 'class': 'mf-mt' }, this._profilesEl)
		]);

		this.paintChip();
		this.paintProfiles();
		this.paintDownload();

		/* Auto-read the chip once on page entry (single lpac session, no polling) */
		this.paintLock();
		if (lpacOk && devs.length && !readBusy())
			window.setTimeout(function() { self.readAll(); }, 250);

		return rootEl;
	}
});
