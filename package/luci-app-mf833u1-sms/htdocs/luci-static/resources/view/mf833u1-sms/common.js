'use strict';
'require baseclass';
'require rpc';
'require ui';

/*
 * Shared helpers for luci-app-mf833u1-sms views.
 * Loaded by every tab via:  'require view.mf833u1-sms.common as mf';
 *
 * Security note: LuCI's E()/dom.append() treats a *bare string* child as
 * innerHTML. Every helper here routes text through el(), which always wraps
 * strings in an array so they become text nodes (SMS bodies, lpac output,
 * carrier names and logs are all untrusted).
 */

var OBJ = 'luci.mf833u1-sms';
var STYLE_ID = 'mf833u1-sms-style';
var STYLE_VER = '5';

var stylePromise = null;

/* Inject the shared stylesheet once; resolves when loaded (or after 2.5s
 * fallback) so views can await it in load() and avoid an unstyled flash. */
function ensureStyle() {
	if (stylePromise)
		return stylePromise;
	stylePromise = new Promise(function(resolve) {
		var existing = document.getElementById(STYLE_ID);
		if (existing) {
			resolve();
			return;
		}
		var href = L.resource('view/mf833u1-sms/style.css');
		href += (href.indexOf('?') === -1 ? '?' : '&') + 'mfv=' + STYLE_VER;
		var link = document.createElement('link');
		var done = false;
		var finish = function() {
			if (!done) {
				done = true;
				resolve();
			}
		};
		link.id = STYLE_ID;
		link.rel = 'stylesheet';
		link.href = href;
		link.addEventListener('load', finish);
		link.addEventListener('error', finish);
		window.setTimeout(finish, 2500);
		document.head.appendChild(link);
	});
	return stylePromise;
}

function flatten(kids, out) {
	for (var i = 0; i < kids.length; i++) {
		var k = kids[i];
		if (k === null || k === undefined || k === false)
			continue;
		if (Array.isArray(k))
			flatten(k, out);
		else if (typeof k === 'object' && k.nodeType)
			out.push(k);
		else
			out.push(String(k));
	}
	return out;
}

/* Safe element factory: strings always become text nodes. */
function el(tag, attrs, kids) {
	if (kids === null || kids === undefined)
		return E(tag, attrs || {});
	if (!Array.isArray(kids))
		kids = [kids];
	return E(tag, attrs || {}, flatten(kids, []));
}

function str(v, dflt) {
	if (v === null || v === undefined || v === '')
		return (dflt !== undefined) ? dflt : '';
	return String(v);
}

function isObj(v) {
	return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/* ---------- RPC ---------- */

function normalise(res) {
	if (typeof res === 'number') {
		var t = '';
		try { t = rpc.getStatusText(res); } catch (e) { t = ''; }
		return { ok: false, error: 'ubus 错误 ' + res + (t ? '：' + t : ''), ubus_code: res, timeout: res === 7 };
	}
	if (!res || typeof res !== 'object')
		return { ok: false, error: '后端返回空响应' };
	return res;
}

function failure(err) {
	var m = (err && err.message) ? err.message : String(err || '未知错误');
	var isTimeout = /time ?out|timed out|超时/i.test(m);
	return { ok: false, error: isTimeout ? '请求超时：' + m : m, rpc_failed: true, timeout: isTimeout };
}

/*
 * declare(method, params[, timeoutSec]) → function(...args) → Promise<object>
 * The returned promise never rejects; failures resolve to {ok:false,error}.
 * timeoutSec temporarily raises L.env.rpctimeout for this call only
 * (LuCI reads it synchronously when the request is issued).
 */
function declare(method, params, timeoutSec) {
	var fn = rpc.declare({
		object: OBJ,
		method: method,
		params: params || [],
		expect: {}
	});

	return function() {
		var args = Array.prototype.slice.call(arguments);
		var prev = L.env.rpctimeout;
		var p;
		if (timeoutSec)
			L.env.rpctimeout = timeoutSec;
		try {
			p = fn.apply(null, args);
		}
		catch (e) {
			p = Promise.reject(e);
		}
		finally {
			if (timeoutSec)
				L.env.rpctimeout = prev;
		}
		return Promise.resolve(p).then(normalise, failure);
	};
}

function errText(res, dflt) {
	if (!res)
		return dflt || '未知错误';
	var e = res.error || res.stderr || res.message;
	if (!e && isObj(res.result) && res.result.result !== undefined)
		e = '棒子返回：' + res.result.result;
	return str(e, dflt || '未知错误');
}

/* goform setters return {ok:true,result:{result:"success"}} even on failure */
function goformOk(res) {
	if (!res || !res.ok)
		return false;
	if (isObj(res.result) && res.result.result !== undefined) {
		var r = String(res.result.result).toLowerCase();
		return r === 'success' || r === '0' || r === 'ok' || r === 'true';
	}
	return true;
}

/* ---------- Notifications ---------- */

function notify(msg, type) {
	var node = el('p', {}, msg);
	if (type === 'danger' || type === 'error')
		return ui.addNotification(null, node, 'danger');
	if (typeof ui.addTimeLimitedNotification === 'function')
		return ui.addTimeLimitedNotification(null, node, type === 'warning' ? 7000 : 4000, type || 'info');
	return ui.addNotification(null, node, type || 'info');
}

/* ---------- Clipboard (works on plain-HTTP LuCI too) ---------- */

function fallbackCopy(text) {
	var ta = document.createElement('textarea');
	ta.value = text;
	ta.setAttribute('readonly', '');
	ta.style.position = 'fixed';
	ta.style.top = '-1000px';
	ta.style.opacity = '0';
	document.body.appendChild(ta);
	ta.select();
	try { ta.setSelectionRange(0, text.length); } catch (e) {}
	var ok = false;
	try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
	document.body.removeChild(ta);
	return ok;
}

function copyText(text) {
	text = str(text);
	if (!text)
		return Promise.resolve(false);
	if (window.isSecureContext && navigator.clipboard && navigator.clipboard.writeText) {
		return navigator.clipboard.writeText(text).then(function() { return true; }, function() {
			return fallbackCopy(text);
		});
	}
	return Promise.resolve(fallbackCopy(text));
}

/* Small "复制" button that flips to "已复制" briefly */
function copyBtn(text, label) {
	var b = el('button', { 'type': 'button', 'class': 'mf-iconbtn', 'title': '复制到剪贴板' }, label || '复制');
	b.addEventListener('click', function(ev) {
		ev.preventDefault();
		ev.stopPropagation();
		copyText(text).then(function(ok) {
			if (!ok) {
				notify('浏览器阻止了自动复制，请手动选择：' + text, 'warning');
				return;
			}
			b.classList.add('is-done');
			b.textContent = '已复制';
			setTimeout(function() {
				b.classList.remove('is-done');
				b.textContent = label || '复制';
			}, 1500);
		});
	});
	return b;
}

/* ---------- Building blocks ---------- */

function pill(text, tone, extraCls) {
	return el('span', { 'class': 'mf-pill' + (tone ? ' is-' + tone : '') + (extraCls ? ' ' + extraCls : '') }, text);
}

function dot(tone) {
	return el('span', { 'class': 'mf-dot' + (tone ? ' is-' + tone : '') });
}

function chip(text, tone) {
	return el('span', { 'class': 'mf-chip' + (tone ? ' is-' + tone : '') }, text);
}

/*
 * btn(label, opts) — LuCI-themed button.
 *   opts.kind: 'action' | 'apply' | 'positive' | 'negative' | 'neutral' | 'remove' | 'save'
 *   opts.click: function(ev) → may return a Promise (button spins while pending)
 *   opts.small, opts.disabled, opts.title
 */
function btn(label, opts) {
	opts = opts || {};
	var attrs = {
		'type': 'button',
		'class': 'btn cbi-button cbi-button-' + (opts.kind || 'neutral') + ' mf-btn' + (opts.small ? ' mf-btn-sm' : ''),
		'disabled': opts.disabled ? '' : null,
		'title': opts.title || null
	};
	if (typeof opts.click === 'function')
		attrs.click = ui.createHandlerFn(null, opts.click);
	return el('button', attrs, label);
}

/*
 * seg(options, current, onPick, opts)
 *   options: [{ value, label, title? }]
 *   onPick(value) → Promise; control is locked while pending.
 * Returns the root node; root.setValue(v) updates the active item.
 */
function seg(options, current, onPick, opts) {
	opts = opts || {};
	var root = el('div', { 'class': 'mf-seg', 'role': 'radiogroup' });
	var buttons = [];

	function setActive(v) {
		for (var i = 0; i < buttons.length; i++) {
			var on = String(buttons[i].getAttribute('data-value')) === String(v);
			buttons[i].classList.toggle('is-active', on);
			buttons[i].setAttribute('aria-checked', on ? 'true' : 'false');
		}
	}

	options.forEach(function(o) {
		var b = el('button', {
			'type': 'button',
			'class': 'mf-seg-btn',
			'role': 'radio',
			'data-value': String(o.value),
			'title': o.title || null,
			'disabled': (opts.disabled || o.disabled) ? '' : null
		}, o.label);
		b.addEventListener('click', function(ev) {
			ev.preventDefault();
			if (root.classList.contains('is-busy'))
				return;
			if (!opts.allowSame && b.classList.contains('is-active'))
				return;
			var prevActive = root.querySelector('.mf-seg-btn.is-active');
			var prevVal = prevActive ? prevActive.getAttribute('data-value') : null;
			root.classList.add('is-busy');
			setActive(o.value);
			Promise.resolve(onPick ? onPick(o.value) : true).then(function(ok) {
				if (ok === false)
					setActive(prevVal);
			}, function() {
				setActive(prevVal);
			}).then(function() {
				root.classList.remove('is-busy');
			});
		});
		buttons.push(b);
		root.appendChild(b);
	});

	setActive(current);
	root.setValue = setActive;
	return root;
}

/* toggle(checked, onChange(bool) → Promise<bool|undefined>, label) */
function toggle(checked, onChange, label, opts) {
	opts = opts || {};
	var input = el('input', {
		'type': 'checkbox',
		'class': 'mf-switch-input',
		'checked': checked ? '' : null,
		'disabled': opts.disabled ? '' : null
	});
	input.addEventListener('change', function() {
		var want = input.checked;
		if (!onChange)
			return;
		input.disabled = true;
		Promise.resolve(onChange(want)).then(function(ok) {
			if (ok === false)
				input.checked = !want;
		}, function() {
			input.checked = !want;
		}).then(function() {
			input.disabled = !!opts.disabled;
		});
	});
	var node = el('label', { 'class': 'mf-switch' }, [
		input,
		el('span', { 'class': 'mf-switch-track' }),
		label ? el('span', {}, label) : null
	]);
	node.input = input;
	return node;
}

function card(title, opts, body) {
	opts = opts || {};
	var head = null;
	if (title || opts.actions) {
		head = el('div', { 'class': 'mf-card-head' }, [
			el('h3', { 'class': 'mf-card-title' + (opts.large ? ' is-lg' : '') }, [
				opts.icon ? el('span', { 'class': 'mf-card-icon' + (opts.iconTone ? ' is-' + opts.iconTone : '') }, opts.icon) : null,
				title
			]),
			opts.actions ? el('div', { 'class': 'mf-row' }, opts.actions) : null
		]);
	}
	return el('div', { 'class': 'mf-card' + (opts.cls ? ' ' + opts.cls : '') }, [head, body]);
}

/* kv([[label, value], ...]) — value may be node, string or array */
function kv(rows) {
	var kids = [];
	rows.forEach(function(r) {
		if (!r)
			return;
		kids.push(el('dt', {}, r[0]));
		kids.push(el('dd', {}, (r[1] === null || r[1] === undefined || r[1] === '') ? el('span', { 'class': 'mf-muted' }, '—') : r[1]));
	});
	return el('dl', { 'class': 'mf-kv' }, kids);
}

function banner(tone, title, text, icon) {
	var icons = { warn: '⚠', err: '✕', info: 'ℹ', ok: '✓' };
	return el('div', { 'class': 'mf-banner' + (tone ? ' is-' + tone : '') }, [
		el('span', { 'class': 'mf-banner-ico' }, icon || icons[tone] || 'ℹ'),
		el('div', { 'class': 'mf-banner-body' }, [
			title ? el('b', {}, title) : null,
			text ? (typeof text === 'object' && !Array.isArray(text) ? text : el('span', {}, text)) : null
		])
	]);
}

function empty(icon, title, text, extra) {
	return el('div', { 'class': 'mf-empty' }, [
		el('div', { 'class': 'mf-empty-ico' }, icon || '∅'),
		title ? el('div', { 'class': 'mf-empty-title' }, title) : null,
		text ? el('div', { 'class': 'mf-empty-text' }, text) : null,
		extra || null
	]);
}

function skeleton(lines) {
	var kids = [];
	for (var i = 0; i < (lines || 3); i++)
		kids.push(el('span', { 'class': 'mf-skel', 'style': 'width:' + (90 - i * 17) + '%' }));
	return el('div', {}, kids);
}

function details(summary, body, open, cls) {
	return el('details', { 'class': 'mf-details' + (cls ? ' ' + cls : ''), 'open': open ? '' : null }, [
		el('summary', { 'class': 'mf-summary' }, summary),
		el('div', { 'class': 'mf-details-body' }, body)
	]);
}

/* ---------- Modals ---------- */

function modalWrap(children) {
	return el('div', { 'class': 'mf-app mf-modal' }, children);
}

/*
 * confirm({ title, body, ok, danger, quote }) → Promise<boolean>
 * title must be a static string (it is rendered via innerHTML by LuCI).
 */
function confirm(opts) {
	return new Promise(function(resolve) {
		var cancel = el('button', { 'type': 'button', 'class': 'btn cbi-button cbi-button-neutral' }, opts.cancel || '取消');
		var ok = el('button', {
			'type': 'button',
			'class': 'btn cbi-button ' + (opts.danger ? 'cbi-button-negative' : 'cbi-button-action')
		}, opts.ok || '确定');
		cancel.addEventListener('click', function() { ui.hideModal(); resolve(false); });
		ok.addEventListener('click', function() { ui.hideModal(); resolve(true); });
		ui.showModal(opts.title || '请确认', [
			modalWrap([
				el('div', { 'class': 'mf-modal-body' }, [
					opts.body ? (typeof opts.body === 'object' && !Array.isArray(opts.body) ? opts.body : el('p', { 'style': 'margin:0' }, opts.body)) : null,
					opts.quote ? el('div', { 'class': 'mf-quote' + (opts.danger ? ' is-danger' : '') }, opts.quote) : null
				]),
				el('div', { 'class': 'right mf-modal-actions' }, [cancel, ok])
			])
		]);
		setTimeout(function() { ok.focus(); }, 30);
	});
}

/* prompt({ title, label, value, placeholder, ok, maxlength }) → Promise<string|null> */
function promptText(opts) {
	return new Promise(function(resolve) {
		var input = el('input', {
			'type': 'text',
			'class': 'cbi-input-text mf-input',
			'value': str(opts.value),
			'placeholder': opts.placeholder || '',
			'maxlength': opts.maxlength ? String(opts.maxlength) : null
		});
		var cancel = el('button', { 'type': 'button', 'class': 'btn cbi-button cbi-button-neutral' }, '取消');
		var ok = el('button', { 'type': 'button', 'class': 'btn cbi-button cbi-button-action' }, opts.ok || '保存');
		function submit() { ui.hideModal(); resolve(input.value); }
		cancel.addEventListener('click', function() { ui.hideModal(); resolve(null); });
		ok.addEventListener('click', submit);
		input.addEventListener('keydown', function(ev) { if (ev.key === 'Enter') { ev.preventDefault(); submit(); } });
		ui.showModal(opts.title || '编辑', [
			modalWrap([
				el('div', { 'class': 'mf-modal-body' }, [
					opts.body ? el('p', { 'style': 'margin:0' }, opts.body) : null,
					el('div', { 'class': 'mf-field' }, [
						opts.label ? el('label', {}, opts.label) : null,
						input
					])
				]),
				el('div', { 'class': 'right mf-modal-actions' }, [cancel, ok])
			])
		]);
		setTimeout(function() { input.focus(); input.select(); }, 30);
	});
}

/* info modal with arbitrary content + close button */
function infoModal(title, content) {
	var close = el('button', { 'type': 'button', 'class': 'btn cbi-button cbi-button-action' }, '关闭');
	close.addEventListener('click', function() { ui.hideModal(); });
	ui.showModal(title, [
		modalWrap([
			el('div', { 'class': 'mf-modal-body' }, content),
			el('div', { 'class': 'right mf-modal-actions' }, [close])
		])
	]);
}

/* Push test result modal (shared by overview + settings) */
function showPushResults(title, res) {
	if (!res || !res.results || !res.results.length) {
		notify(errText(res, '推送测试失败，请确认配置已“保存并应用”。'), 'danger');
		return;
	}
	var okCount = res.results.filter(function(r) { return r.ok; }).length;
	var rows = res.results.map(function(r) {
		return el('div', { 'class': 'mf-result' }, [
			el('span', { 'class': 'mf-result-ico ' + (r.ok ? 'mf-tone-ok' : 'mf-tone-err') }, r.ok ? '✓' : '✕'),
			el('div', { 'style': 'min-width:0;flex:1' }, [
				el('div', { 'class': 'mf-row' }, [
					el('b', {}, str(r.name, '未命名')),
					typeBadge(r.type)
				]),
				r.error
					? el('div', { 'class': 'mf-small mf-tone-err mf-break', 'style': 'margin-top:2px' }, r.error)
					: el('div', { 'class': 'mf-small mf-muted' }, r.detail ? ('已送达 · ' + r.detail) : '已送达，请在对应客户端查看测试消息')
			])
		]);
	});
	infoModal(title, [
		banner(okCount === res.results.length ? 'ok' : (okCount ? 'warn' : 'err'),
			okCount + ' / ' + res.results.length + ' 个通道推送成功', null),
		el('div', {}, rows)
	]);
}

var TYPE_LABELS = {
	feishu: '飞书',
	telegram: 'Telegram',
	bark: 'Bark',
	dingtalk: '钉钉',
	generic: 'Webhook',
	sms: '短信转发'
};

function typeBadge(type) {
	var t = TYPE_LABELS[type] ? type : 'generic';
	return el('span', { 'class': 'mf-type t-' + t }, TYPE_LABELS[type] || str(type, 'Webhook'));
}

/* ---------- Formatting ---------- */

function formatBytes(val) {
	var n = parseFloat(val);
	if (isNaN(n) || n < 0)
		return '—';
	var units = ['B', 'KB', 'MB', 'GB', 'TB'];
	var idx = 0;
	while (n >= 1024 && idx < units.length - 1) {
		n /= 1024;
		idx++;
	}
	return n.toFixed(idx === 0 ? 0 : (n >= 100 ? 0 : (n >= 10 ? 1 : 2))) + ' ' + units[idx];
}

function formatUptime(sec) {
	var s = parseInt(sec, 10);
	if (isNaN(s) || s < 0)
		return '—';
	var d = Math.floor(s / 86400);
	var h = Math.floor((s % 86400) / 3600);
	var m = Math.floor((s % 3600) / 60);
	if (d > 0)
		return d + ' 天 ' + h + ' 小时';
	if (h > 0)
		return h + ' 小时 ' + m + ' 分';
	return m + ' 分钟';
}

/* Build a view root wrapper and make sure CSS is loaded */
function root(cls, children) {
	ensureStyle();
	return el('div', { 'class': 'mf-app' + (cls ? ' ' + cls : '') }, children);
}

return baseclass.extend({
	OBJ: OBJ,
	ensureStyle: ensureStyle,
	el: el,
	str: str,
	isObj: isObj,
	declare: declare,
	errText: errText,
	goformOk: goformOk,
	notify: notify,
	copyText: copyText,
	copyBtn: copyBtn,
	pill: pill,
	dot: dot,
	chip: chip,
	btn: btn,
	seg: seg,
	toggle: toggle,
	card: card,
	kv: kv,
	banner: banner,
	empty: empty,
	skeleton: skeleton,
	details: details,
	modalWrap: modalWrap,
	confirm: confirm,
	promptText: promptText,
	infoModal: infoModal,
	showPushResults: showPushResults,
	typeBadge: typeBadge,
	TYPE_LABELS: TYPE_LABELS,
	formatBytes: formatBytes,
	formatUptime: formatUptime,
	root: root
});
