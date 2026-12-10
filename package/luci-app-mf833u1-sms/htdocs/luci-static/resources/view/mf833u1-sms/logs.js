'use strict';
'require view';
'require poll';
'require dom';
'require view.mf833u1-sms.common as mf';

var el = mf.el;

var callGetLogs = mf.declare('get_logs', ['lines']);

function logLevel(line) {
	if (/error|fail|exception|traceback|失败|错误|异常/i.test(line))
		return 'err';
	if (/warn|retry|timeout|重试|超时|警告/i.test(line))
		return 'warn';
	if (/success|成功|已推送|已转发|delivered|forwarded|started|已启动/i.test(line))
		return 'ok';
	return 'info';
}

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

function formatClock(d) {
	function pad(n) { return n < 10 ? '0' + n : String(n); }
	return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}

return view.extend({
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	_lines: 200,
	_level: 'all',
	_query: '',
	_autoRefresh: true,
	_loading: false,
	_reqSeq: 0,
	_painted: false,
	_res: null,
	_rawLines: [],
	_filteredLines: [],
	_updatedAt: null,

	load: function() {
		return Promise.all([callGetLogs(this._lines), mf.ensureStyle()]).then(function(r) {
			return r[0];
		});
	},

	parseRes: function(res) {
		this._res = res || { ok: false, error: '无法读取运行日志' };
		this._rawLines = String((res && res.logs) || '')
			.split('\n')
			.filter(function(l) { return l.trim() !== ''; });
		this._updatedAt = new Date();
	},

	computeFiltered: function() {
		var lvl = this._level;
		var q = (this._query || '').toLowerCase();
		var errCount = 0;
		var warnCount = 0;
		var out = [];

		for (var i = 0; i < this._rawLines.length; i++) {
			var line = this._rawLines[i];
			var lv = logLevel(line);
			if (lv === 'err') errCount++;
			else if (lv === 'warn') warnCount++;
			if (lvl !== 'all' && lv !== lvl)
				continue;
			if (q && line.toLowerCase().indexOf(q) === -1)
				continue;
			out.push({ line: line, level: lv });
		}

		this._filteredLines = out;
		this._errCount = errCount;
		this._warnCount = warnCount;
		return out;
	},

	paintHeroMeta: function() {
		var shown = this._filteredLines.length;
		var fetched = this._rawLines.length;
		var total = (this._res && typeof this._res.total === 'number') ? this._res.total : fetched;
		var filtered = this._level !== 'all' || !!this._query;

		var countText = filtered
			? ('匹配 ' + shown + ' / ' + fetched + ' 行')
			: (total > fetched ? ('最近 ' + fetched + ' / 共 ' + total + ' 行') : ('共 ' + fetched + ' 行'));

		var badges = [mf.pill(countText, 'info')];
		if (this._errCount > 0)
			badges.push(mf.pill('错误 ' + this._errCount, 'err'));
		if (this._warnCount > 0)
			badges.push(mf.pill('警告 ' + this._warnCount, 'warn'));
		badges.push(mf.pill(this._autoRefresh ? '● 自动刷新（5s）' : '自动刷新已暂停', this._autoRefresh ? 'ok' : 'muted'));
		dom.content(this._heroBadgesEl, badges);

		var sub = [el('span', { 'class': 'mf-muted mf-mono' }, 'logread -e mf833u1-sms')];
		if (this._updatedAt)
			sub.push(el('span', { 'class': 'mf-muted mf-num' }, '· 更新于 ' + formatClock(this._updatedAt)));
		dom.content(this._heroSubEl, sub);
	},

	paintLogs: function(forceBottom) {
		var pre = this._logEl;
		var atBottom = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 28;
		var items = this.computeFiltered();
		var q = this._query;

		this.paintHeroMeta();

		if (this._res && this._res.ok === false && !this._rawLines.length) {
			dom.content(this._alertEl, mf.banner('err', '读取日志失败', mf.errText(this._res, '无法执行 logread')));
		} else {
			dom.content(this._alertEl, null);
		}

		if (!items.length) {
			var emptyText = this._rawLines.length
				? '当前筛选条件下没有匹配的日志行'
				: '暂无 mf833u1-sms 运行日志（服务未启动或尚未产生输出）';
			dom.content(pre, [el('span', { 'class': 'mf-log-empty' }, emptyText)]);
			this._painted = true;
			return;
		}

		dom.content(pre, items.map(function(item) {
			var line = item.line;
			var tone = item.level !== 'info' ? (' is-' + item.level) : '';
			var idx = line.indexOf(']: ');
			if (idx > 0 && idx < 90) {
				return el('span', { 'class': 'mf-log-line' + tone }, [
					el('span', { 'class': 'mf-log-ts' }, highlight(line.substring(0, idx + 2), q)),
					highlight(line.substring(idx + 2), q)
				]);
			}
			return el('span', { 'class': 'mf-log-line' + tone }, highlight(line, q));
		}));

		if (forceBottom || atBottom || !this._painted)
			pre.scrollTop = pre.scrollHeight;
		this._painted = true;
	},

	refreshNow: function(forceBottom, force) {
		var self = this;
		if (this._loading && !force)
			return Promise.resolve();
		var seq = ++this._reqSeq;
		this._loading = true;
		return callGetLogs(this._lines).then(function(res) {
			if (seq !== self._reqSeq)
				return;
			self._loading = false;
			self.parseRes(res);
			self.paintLogs(!!forceBottom);
		}, function() {
			if (seq === self._reqSeq)
				self._loading = false;
		});
	},

	onCopyLogs: function() {
		var lines = this._filteredLines.map(function(item) { return item.line; });
		if (!lines.length) {
			mf.notify('当前没有可复制的日志', 'warning');
			return Promise.resolve();
		}
		return mf.copyText(lines.join('\n')).then(function(ok) {
			if (ok)
				mf.notify('已复制 ' + lines.length + ' 行日志到剪贴板');
			else
				mf.notify('浏览器阻止了自动复制，请手动选择日志文本', 'warning');
		});
	},

	render: function(initialRes) {
		var self = this;
		this.parseRes(initialRes);

		this._heroBadgesEl = el('span', { 'class': 'mf-row' });
		this._heroSubEl = el('div', { 'class': 'mf-hero-sub' });
		this._alertEl = el('div', {});
		this._logEl = el('pre', { 'class': 'mf-log is-full' });

		var autoToggle = mf.toggle(this._autoRefresh, function(on) {
			self._autoRefresh = !!on;
			self.paintHeroMeta();
			if (on)
				return self.refreshNow(false, true);
			return true;
		}, '自动刷新');

		var hero = el('div', { 'class': 'mf-hero' }, [
			el('div', { 'class': 'mf-hero-main' }, [
				el('h2', { 'class': 'mf-hero-title' }, [
					'运行日志',
					this._heroBadgesEl
				]),
				this._heroSubEl
			]),
			el('div', { 'class': 'mf-hero-actions' }, [
				autoToggle,
				mf.btn('立即刷新', {
					kind: 'action',
					click: function() { return self.refreshNow(false, true); }
				}),
				mf.btn('复制当前日志', {
					kind: 'neutral',
					click: function() { return self.onCopyLogs(); }
				})
			])
		]);

		var searchInput = el('input', {
			'type': 'search',
			'class': 'cbi-input-text mf-input',
			'placeholder': '按关键词过滤日志（如 验证码、飞书、timeout、error）…'
		});
		searchInput.addEventListener('input', function() {
			self._query = (searchInput.value || '').trim();
			self.paintLogs(false);
		});

		var levelSeg = mf.seg([
			{ value: 'all', label: '全部' },
			{ value: 'err', label: '错误' },
			{ value: 'warn', label: '警告' },
			{ value: 'ok', label: '成功' }
		], this._level, function(v) {
			self._level = v;
			self.paintLogs(false);
			return true;
		});

		var linesSeg = mf.seg([
			{ value: 80, label: '80 行' },
			{ value: 200, label: '200 行' },
			{ value: 500, label: '500 行' }
		], this._lines, function(v) {
			self._lines = parseInt(v, 10) || 200;
			return self.refreshNow(true, true);
		});

		var bottomBtn = el('button', {
			'type': 'button',
			'class': 'mf-iconbtn',
			'title': '滚动到最新日志底部'
		}, '↓ 滚到底部');
		bottomBtn.addEventListener('click', function() {
			self._logEl.scrollTop = self._logEl.scrollHeight;
		});

		var toolbar = el('div', { 'class': 'mf-toolbar' }, [
			el('div', { 'class': 'mf-search' }, [
				el('span', { 'class': 'mf-search-ico' }, '⌕'),
				searchInput
			]),
			levelSeg,
			el('span', { 'class': 'mf-spacer' }),
			linesSeg,
			bottomBtn
		]);

		var logCard = mf.card(null, { cls: 'mf-log-card' }, this._logEl);

		var rootEl = mf.root('mf-logs', [
			hero,
			this._alertEl,
			toolbar,
			logCard
		]);

		this.paintLogs(true);
		window.setTimeout(function() { self._logEl.scrollTop = self._logEl.scrollHeight; }, 60);

		poll.add(L.bind(function() {
			if (!this._autoRefresh)
				return Promise.resolve();
			return this.refreshNow(false);
		}, this), 5);

		return rootEl;
	}
});
