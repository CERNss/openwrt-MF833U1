'use strict';
'require view';
'require poll';
'require dom';
'require ui';
'require view.mf833u1-sms.common as mf';

var el = mf.el;

var callSmsList = mf.declare('sms_list', ['store', 'inbox_only', 'limit'], 25);
var callSmsSend = mf.declare('sms_send', ['number', 'text'], 25);
var callSmsDelete = mf.declare('sms_delete', ['id'], 25);

var LIMIT = 50;

var TAG_INFO = {
	'1': { label: '未读', tone: 'info' },
	'0': { label: '已读', tone: 'muted' },
	'2': { label: '已发送', tone: 'violet' },
	'3': { label: '发送失败', tone: 'err' },
	'4': { label: '草稿', tone: 'warn' }
};

var STORE_LABEL = { nv: '机身', sim: 'SIM' };

var QUICK = [
	{ label: '查话费（移动）', number: '10086', text: 'CXHF' },
	{ label: '查流量（移动）', number: '10086', text: 'CXLL' },
	{ label: '查流量（联通）', number: '10010', text: 'CXLL' }
];

/* Build highlighted text nodes without ever using innerHTML */
function highlight(text, query) {
	text = String(text || '');
	if (!query)
		return [text];
	var out = [];
	var lower = text.toLowerCase();
	var q = query.toLowerCase();
	var pos = 0;
	var idx;
	while ((idx = lower.indexOf(q, pos)) !== -1) {
		if (idx > pos)
			out.push(text.substring(pos, idx));
		out.push(el('mark', {}, text.substring(idx, idx + q.length)));
		pos = idx + q.length;
	}
	if (pos < text.length)
		out.push(text.substring(pos));
	return out;
}

function avatarText(number) {
	var n = String(number || '').replace(/^\+?86/, '');
	if (!n)
		return '?';
	if (/^\d+$/.test(n))
		return n.length > 2 ? n.slice(-2) : n;
	return n.charAt(0).toUpperCase();
}

/* GSM-7 vs UCS-2 segment estimate */
function smsSegments(text) {
	var len = text.length;
	if (!len)
		return 0;
	var unicode = /[^\x00-\x7f]/.test(text);
	var single = unicode ? 70 : 160;
	var multi = unicode ? 67 : 153;
	return len <= single ? 1 : Math.ceil(len / multi);
}

return view.extend({
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	_store: 'all',
	_inboxOnly: true,
	_query: '',
	_res: null,
	_loading: false,
	_draftNum: '',
	_draftText: '',

	load: function() {
		return Promise.all([callSmsList(this._store, this._inboxOnly, LIMIT), mf.ensureStyle()]).then(function(r) { return r[0]; });
	},

	/* ---------------- list ---------------- */

	renderMessage: function(m) {
		var self = this;
		var q = this._query;
		var tag = TAG_INFO[String(m.tag)] || { label: mf.str(m.tag_label, String(m.tag)), tone: 'muted' };
		var fwd = m.forwarded_targets || [];
		var code = mf.str(m.extracted_code);
		var isInbox = String(m.tag) === '0' || String(m.tag) === '1';

		var otp = null;
		if (code) {
			var copyLbl = el('span', { 'class': 'mf-otp-copy' }, '点击复制');
			otp = el('button', { 'type': 'button', 'class': 'mf-otp', 'title': '复制验证码' }, [
				el('span', { 'style': 'display:flex;flex-direction:column;align-items:flex-start' }, [
					el('span', { 'class': 'mf-otp-label' }, '验证码'),
					el('span', { 'class': 'mf-otp-code' }, code)
				]),
				copyLbl
			]);
			otp.addEventListener('click', function() {
				mf.copyText(code).then(function(ok) {
					if (!ok) {
						mf.notify('浏览器阻止了自动复制，验证码：' + code, 'warning');
						return;
					}
					otp.classList.add('is-done');
					copyLbl.textContent = '已复制 ✓';
					window.setTimeout(function() {
						otp.classList.remove('is-done');
						copyLbl.textContent = '点击复制';
					}, 1800);
				});
			});
		}

		var fwdNode;
		if (fwd.length) {
			fwdNode = el('div', { 'class': 'mf-chips' }, [el('span', { 'class': 'mf-small mf-muted' }, '已转发 →')].concat(
				fwd.map(function(name) { return mf.chip('✓ ' + name, 'ok'); })));
		} else {
			fwdNode = el('span', { 'class': 'mf-small mf-muted' }, isInbox ? '尚未转发' : '');
		}

		var delBtn = el('button', { 'type': 'button', 'class': 'mf-iconbtn mf-tone-err', 'title': '删除这条短信' }, '删除');
		delBtn.addEventListener('click', function() { self.onDelete(m); });

		return el('div', { 'class': 'mf-sms' + (String(m.tag) === '1' ? ' is-unread' : '') }, [
			el('div', { 'class': 'mf-avatar' }, avatarText(m.number)),
			el('div', { 'class': 'mf-sms-main' }, [
				el('div', { 'class': 'mf-sms-head' }, [
					el('span', { 'class': 'mf-sms-from' }, highlight(mf.str(m.number, '未知号码'), q)),
					mf.pill(tag.label, tag.tone),
					mf.pill(STORE_LABEL[m.store] || mf.str(m.store).toUpperCase(), 'muted'),
					el('span', { 'class': 'mf-sms-date' }, mf.str(m.date, ''))
				]),
				el('div', { 'class': 'mf-sms-body' }, highlight(m.content, q)),
				otp,
				el('div', { 'class': 'mf-sms-foot' }, [fwdNode, delBtn])
			])
		]);
	},

	renderList: function() {
		var res = this._res;
		if (!res || !res.ok) {
			return mf.banner('err', '读取短信失败', mf.errText(res, '无法连接 MF833U1，请确认棒子在线。'));
		}
		var all = res.messages || [];
		var q = (this._query || '').toLowerCase();
		var shown = q ? all.filter(function(m) {
			return String(m.number || '').toLowerCase().indexOf(q) !== -1 ||
				String(m.content || '').toLowerCase().indexOf(q) !== -1 ||
				String(m.extracted_code || '').indexOf(q) !== -1;
		}) : all;

		if (!all.length)
			return mf.empty('📭', '没有短信', this._inboxOnly ? '收件箱是空的。可关闭「仅收件箱」查看已发送和草稿。' : '当前存储位置没有任何短信。');
		if (!shown.length)
			return mf.empty('🔍', '没有匹配的短信', '没有号码或内容包含「' + this._query + '」的短信。');

		var self = this;
		return el('div', { 'class': 'mf-sms-list' }, shown.map(function(m) { return self.renderMessage(m); }));
	},

	renderStats: function() {
		var res = this._res;
		if (!res || !res.ok)
			return [];
		var all = res.messages || [];
		var unread = all.filter(function(m) { return String(m.tag) === '1'; }).length;
		var codes = all.filter(function(m) { return !!m.extracted_code; }).length;
		var out = [mf.pill('共 ' + all.length + ' 条', 'muted')];
		if (unread)
			out.push(mf.pill('未读 ' + unread, 'info'));
		if (codes)
			out.push(mf.pill('验证码 ' + codes, 'violet'));
		return out;
	},

	paintList: function() {
		var res = this._res;
		if (this._domainEl) {
			if (res && res.ok && String(res.domain_stat || '').toUpperCase() === 'PS_ONLY') {
				dom.content(this._domainEl, mf.banner('warn', '当前仅附着 4G 纯数据域（PS_ONLY），可能无法收发短信',
					'MF833U1 不支持 VoLTE / IMS 短信，当前运营商基站未下发 CS / SGs 短信通道（4G 上网不受影响）。可到首页尝试切换「仅 3G」或更换支持 CS/SGs 的卡 / 海外 eSIM。'));
			} else {
				dom.content(this._domainEl, null);
			}
		}
		dom.content(this._listEl, this.renderList());
		dom.content(this._statsEl, this.renderStats());
	},

	reload: function(silent) {
		var self = this;
		if (silent && this._loading)
			return Promise.resolve();
		var token = this._seq = (this._seq || 0) + 1;
		this._loading = true;
		if (!silent)
			this._listEl.style.opacity = '.55';
		return callSmsList(this._store, this._inboxOnly, LIMIT).then(function(res) {
			if (token !== self._seq)
				return; /* a newer request (filter change) superseded this one */
			self._loading = false;
			self._listEl.style.opacity = '';
			if (silent && (!res || !res.ok) && self._res && self._res.ok)
				return; /* keep last good list on transient poll failure */
			self._res = res;
			self.paintList();
		});
	},

	/* ---------------- actions ---------------- */

	onDelete: function(m) {
		var self = this;
		return mf.confirm({
			title: '删除短信',
			body: '确定删除来自 ' + mf.str(m.number, '未知号码') + ' 的这条短信？删除后无法恢复。',
			quote: m.content || '',
			ok: '删除',
			danger: true
		}).then(function(yes) {
			if (!yes)
				return;
			return callSmsDelete(String(m.id)).then(function(res) {
				if (res && res.ok)
					mf.notify('短信已删除');
				else
					mf.notify('删除失败：' + mf.errText(res), 'danger');
				return self.reload();
			});
		});
	},

	openComposeModal: function() {
		var self = this;
		var numInput = el('input', {
			'type': 'tel',
			'class': 'cbi-input-text mf-input',
			'value': this._draftNum || '',
			'placeholder': '收件人号码，例如 10086',
			'autocomplete': 'off'
		});
		var textInput = el('textarea', {
			'class': 'cbi-input-textarea mf-textarea',
			'rows': '4',
			'placeholder': '输入短信内容（支持中文）'
		});
		textInput.value = this._draftText || '';

		var counter = el('span', { 'class': 'mf-counter' }, '0 字');
		function updateCounter() {
			var t = textInput.value || '';
			var segs = smsSegments(t);
			counter.textContent = t.length + ' 字' + (segs ? ' · ' + segs + ' 条短信' : '');
			counter.classList.toggle('is-warn', segs > 1);
		}
		updateCounter();

		numInput.addEventListener('input', function() { self._draftNum = numInput.value; });
		textInput.addEventListener('input', function() {
			self._draftText = textInput.value;
			updateCounter();
		});

		var sendBtn = mf.btn('发送', {
			kind: 'apply',
			click: function() {
				var num = (numInput.value || '').trim();
				var txt = (textInput.value || '').trim();
				if (!/^\+?[0-9]{3,20}$/.test(num)) {
					mf.notify('请输入有效的收件人号码（3~20 位数字，可带 +）', 'warning');
					numInput.focus();
					return Promise.resolve();
				}
				if (!txt) {
					mf.notify('短信内容不能为空', 'warning');
					textInput.focus();
					return Promise.resolve();
				}
				return callSmsSend(num, txt).then(function(res) {
					if (res && res.ok) {
						self._draftNum = '';
						self._draftText = '';
						ui.hideModal();
						var pending = res.result && res.result.pending;
						mf.notify(pending ? ('短信已提交发送至 ' + num + '（基带仍在处理中）') : ('短信已发送至 ' + num));
						return self.reload();
					}
					mf.notify(mf.errText(res, '短信发送失败'), 'danger');
				});
			}
		});

		textInput.addEventListener('keydown', function(ev) {
			if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) {
				ev.preventDefault();
				sendBtn.click();
			}
		});

		var quick = el('div', { 'class': 'mf-chips' }, [el('span', { 'class': 'mf-small mf-muted' }, '常用：')].concat(QUICK.map(function(qk) {
			var b = el('button', { 'type': 'button', 'class': 'mf-iconbtn' }, qk.label);
			b.addEventListener('click', function() {
				numInput.value = qk.number;
				textInput.value = qk.text;
				self._draftNum = qk.number;
				self._draftText = qk.text;
				updateCounter();
				textInput.focus();
			});
			return b;
		})));

		var cancelBtn = el('button', { 'type': 'button', 'class': 'btn cbi-button cbi-button-neutral mf-btn' }, '取消');
		cancelBtn.addEventListener('click', function() { ui.hideModal(); });

		ui.showModal('写短信', [
			mf.modalWrap([
				el('div', { 'class': 'mf-modal-body' }, [
					el('div', { 'class': 'mf-field' }, [el('label', {}, '收件人'), numInput]),
					el('div', { 'class': 'mf-field' }, [el('label', {}, '内容'), textInput]),
					quick,
					el('div', { 'class': 'mf-row-between' }, [
						counter,
						el('span', { 'class': 'mf-small mf-muted' }, 'Ctrl/⌘ + Enter 发送')
					])
				]),
				el('div', { 'class': 'right mf-modal-actions' }, [cancelBtn, sendBtn])
			])
		]);

		window.setTimeout(function() {
			if (numInput.value)
				textInput.focus();
			else
				numInput.focus();
		}, 30);
	},

	/* ---------------- render ---------------- */

	render: function(initial) {
		var self = this;
		this._res = initial;

		var search = el('input', {
			'type': 'search',
			'class': 'cbi-input-text mf-input',
			'placeholder': '搜索号码 / 内容 / 验证码',
			'autocomplete': 'off'
		});
		var timer = null;
		search.addEventListener('input', function() {
			window.clearTimeout(timer);
			timer = window.setTimeout(function() {
				self._query = (search.value || '').trim();
				self.paintList();
			}, 120);
		});

		var storeSeg = mf.seg([
			{ value: 'all', label: '全部' },
			{ value: 'nv', label: '机身 NV' },
			{ value: 'sim', label: 'SIM' }
		], this._store, function(v) {
			self._store = v;
			return self.reload();
		});

		var inboxToggle = mf.toggle(this._inboxOnly, function(on) {
			self._inboxOnly = !!on;
			return self.reload();
		}, '仅收件箱');

		var composeBtn = el('button', { 'type': 'button', 'class': 'btn cbi-button cbi-button-apply mf-btn' }, '✎ 写短信');
		composeBtn.addEventListener('click', function() { self.openComposeModal(); });

		var refreshBtn = mf.btn('刷新', { kind: 'action', click: function() { return self.reload(); } });

		this._statsEl = el('div', { 'class': 'mf-row' });
		this._domainEl = el('div', {});
		this._listEl = el('div', { 'style': 'transition:opacity .15s' });

		var rootEl = mf.root('mf-sms-page', [
			el('div', { 'class': 'mf-hero' }, [
				el('div', { 'class': 'mf-hero-main' }, [
					el('h2', { 'class': 'mf-hero-title' }, ['短信收发']),
					el('div', { 'class': 'mf-hero-sub' }, [
						el('span', { 'class': 'mf-muted' }, '直接读取 MF833U1 收件箱，验证码一键复制；每 20 秒自动刷新。'),
						this._statsEl
					])
				]),
				el('div', { 'class': 'mf-hero-actions' }, [composeBtn])
			]),
			this._domainEl,
			el('div', { 'class': 'mf-toolbar' }, [
				el('div', { 'class': 'mf-search' }, [el('span', { 'class': 'mf-search-ico' }, '⌕'), search]),
				storeSeg,
				inboxToggle,
				el('span', { 'class': 'mf-spacer' }),
				refreshBtn
			]),
			this._listEl
		]);

		this.paintList();

		poll.add(L.bind(function() {
			if (document.body.classList.contains('modal-overlay-active'))
				return Promise.resolve();
			return this.reload(true);
		}, this), 20);

		return rootEl;
	}
});
