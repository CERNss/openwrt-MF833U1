'use strict';
'require view';
'require rpc';
'require ui';
'require dom';

var callSmsList = rpc.declare({
	object: 'luci.mf833u1-sms',
	method: 'sms_list',
	params: ['store', 'inbox_only', 'limit'],
	expect: {}
});

var callSmsSend = rpc.declare({
	object: 'luci.mf833u1-sms',
	method: 'sms_send',
	params: ['number', 'text'],
	expect: {}
});

var callSmsDelete = rpc.declare({
	object: 'luci.mf833u1-sms',
	method: 'sms_delete',
	params: ['id'],
	expect: {}
});

var TAG_STYLE = {
	'1': { label: '未读', bg: '#0275d8' },
	'0': { label: '收件箱', bg: '#2e9e5b' },
	'2': { label: '已发送', bg: '#6c757d' },
	'3': { label: '发送失败', bg: '#d9534f' },
	'4': { label: '草稿', bg: '#f0ad4e' }
};

function copyText(text) {
	if (navigator.clipboard && navigator.clipboard.writeText) {
		navigator.clipboard.writeText(text).then(function() {
			ui.addNotification(null, E('p', {}, '已复制验证码：' + text), 'info');
		}).catch(function() {
			ui.addNotification(null, E('p', {}, '验证码：' + text), 'info');
		});
	} else {
		var ta = document.createElement('textarea');
		ta.value = text;
		document.body.appendChild(ta);
		ta.select();
		try { document.execCommand('copy'); } catch (e) {}
		document.body.removeChild(ta);
		ui.addNotification(null, E('p', {}, '已复制验证码：' + text), 'info');
	}
}

return view.extend({
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	_store: 'all',
	_inboxOnly: true,

	load: function() {
		return callSmsList(this._store, this._inboxOnly, 50);
	},

	renderTable: function(data) {
		var self = this;

		if (!data || !data.ok) {
			return E('div', { 'class': 'alert-message warning' }, [
				E('strong', {}, '读取短信失败：'),
				E('span', {}, (data && data.error) || '无法连接 MF833U1，请确认棒子在线。')
			]);
		}

		var msgs = data.messages || [];
		if (!msgs.length) {
			return E('div', { 'class': 'alert-message notice' }, '当前筛选条件下没有短信。');
		}

		var rows = [
			E('tr', { 'class': 'tr table-titles' }, [
				E('th', { 'class': 'th', 'style': 'width:80px;' }, '状态'),
				E('th', { 'class': 'th', 'style': 'width:130px;' }, '号码'),
				E('th', { 'class': 'th', 'style': 'width:155px;' }, '时间'),
				E('th', { 'class': 'th', 'style': 'width:60px;' }, '存储'),
				E('th', { 'class': 'th' }, '内容 / 验证码'),
				E('th', { 'class': 'th', 'style': 'width:120px;' }, '转发状态'),
				E('th', { 'class': 'th right', 'style': 'width:80px;' }, '操作')
			])
		];

		msgs.forEach(function(m) {
			var tinfo = TAG_STYLE[String(m.tag)] || { label: m.tag_label || String(m.tag), bg: '#6c757d' };
			var badge = E('span', {
				'style': 'display:inline-block;padding:2px 6px;border-radius:3px;font-size:11px;color:#fff;background:' + tinfo.bg
			}, tinfo.label);

			var contentNodes = [
				E('div', { 'style': 'white-space:pre-wrap;word-break:break-word;' }, m.content || '')
			];
			if (m.extracted_code) {
				contentNodes.push(E('div', { 'style': 'margin-top:4px;' }, [
					E('span', {
						'style': 'display:inline-block;padding:1px 6px;border-radius:3px;font-size:12px;font-weight:600;background:rgba(2,117,216,0.14);border:1px solid rgba(2,117,216,0.4);margin-right:6px;'
					}, '验证码：' + m.extracted_code),
					E('button', {
						'class': 'cbi-button cbi-button-neutral',
						'style': 'padding:1px 6px;font-size:11px;',
						'click': function() { copyText(m.extracted_code); }
					}, '复制')
				]));
			}

			var fwd = m.forwarded_targets || [];
			var fwdNode = fwd.length
				? E('div', {}, fwd.map(function(name) {
					return E('span', {
						'style': 'display:inline-block;margin:0 4px 3px 0;padding:1px 6px;border-radius:3px;font-size:11px;background:rgba(46,158,91,0.16);border:1px solid rgba(46,158,91,0.45);'
					}, name);
				}))
				: E('span', { 'style': 'opacity:0.6;font-size:12px;' }, '-');

			rows.push(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td' }, badge),
				E('td', { 'class': 'td', 'style': 'font-family:monospace;' }, m.number || '-'),
				E('td', { 'class': 'td', 'style': 'font-size:12px;white-space:nowrap;' }, m.date || '-'),
				E('td', { 'class': 'td' }, (m.store || '').toUpperCase()),
				E('td', { 'class': 'td' }, contentNodes),
				E('td', { 'class': 'td' }, fwdNode),
				E('td', { 'class': 'td right' }, [
					E('button', {
						'class': 'cbi-button cbi-button-negative',
						'style': 'padding:2px 8px;font-size:12px;',
						'click': ui.createHandlerFn(self, 'onDeleteSms', m)
					}, '删除')
				])
			]));
		});

		return E('table', { 'class': 'table cbi-section-table' }, rows);
	},

	reloadList: function() {
		var self = this;
		return callSmsList(this._store, this._inboxOnly, 50).then(function(res) {
			if (self._listContainer)
				dom.content(self._listContainer, self.renderTable(res));
		});
	},

	onSendSms: function() {
		var self = this;
		var num = (this._numInput.value || '').trim();
		var txt = (this._textInput.value || '').trim();
		if (!num || !txt) {
			ui.addNotification(null, E('p', {}, '请输入收件人号码和短信内容。'), 'warning');
			return;
		}
		return callSmsSend(num, txt).then(function(res) {
			if (res && res.ok) {
				ui.addNotification(null, E('p', {}, '短信已提交发送至 ' + num + '。'), 'info');
				self._textInput.value = '';
				if (self._charCount) self._charCount.textContent = '0 字';
				return self.reloadList();
			} else {
				ui.addNotification(null, E('p', {}, '发送失败：' + ((res && (res.error || JSON.stringify(res.result))) || '未知错误')), 'danger');
			}
		});
	},

	onDeleteSms: function(msg) {
		var self = this;
		ui.showModal('确认删除短信', [
			E('p', {}, '确定要删除来自 ' + (msg.number || '未知号码') + '（ID: ' + msg.id + '）的这条短信吗？'),
			E('blockquote', { 'style': 'margin:8px 0;padding:8px 12px;border-left:3px solid #d9534f;background:rgba(0,0,0,0.04);' }, msg.content || ''),
			E('div', { 'class': 'right' }, [
				E('button', {
					'class': 'cbi-button cbi-button-neutral',
					'style': 'margin-right:8px;',
					'click': ui.hideModal
				}, '取消'),
				E('button', {
					'class': 'cbi-button cbi-button-negative',
					'click': ui.createHandlerFn(self, function() {
						ui.hideModal();
						return callSmsDelete(msg.id).then(function(res) {
							if (res && res.ok) {
								ui.addNotification(null, E('p', {}, '已删除短信 ID: ' + msg.id), 'info');
							} else {
								ui.addNotification(null, E('p', {}, '删除失败：' + ((res && res.error) || '未知错误')), 'danger');
							}
							return self.reloadList();
						});
					})
				}, '确认删除')
			])
		]);
	},

	render: function(initialData) {
		var self = this;

		this._numInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'placeholder': '例如 10086 或手机号',
			'style': 'width:260px;max-width:100%;'
		});

		this._charCount = E('span', { 'style': 'font-size:12px;opacity:0.7;margin-left:8px;' }, '0 字');

		this._textInput = E('textarea', {
			'class': 'cbi-input-textarea',
			'rows': '3',
			'placeholder': '输入短信内容（支持中文 Unicode，例如查流量发送 CXLL 到 10086）',
			'style': 'width:100%;max-width:640px;',
			'input': function(ev) {
				self._charCount.textContent = (ev.target.value || '').length + ' 字';
			}
		});

		var storeSelect = E('select', {
			'class': 'cbi-input-select',
			'style': 'width:auto;',
			'change': function(ev) {
				self._store = ev.target.value;
				self.reloadList();
			}
		}, [
			E('option', { 'value': 'all', 'selected': true }, '全部存储 (NV + SIM)'),
			E('option', { 'value': 'nv' }, '仅机身 (NV)'),
			E('option', { 'value': 'sim' }, '仅 SIM 卡')
		]);

		var inboxCheck = E('input', {
			'type': 'checkbox',
			'checked': this._inboxOnly ? 'checked' : null,
			'change': function(ev) {
				self._inboxOnly = !!ev.target.checked;
				self.reloadList();
			}
		});

		this._listContainer = E('div', {}, this.renderTable(initialData));

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, 'MF833U1 短信收发'),
			E('div', { 'class': 'cbi-map-descr' }, '直接通过 ZTE MF833U1 4G 棒子查看收件箱/发件箱、复制验证码、删除短信或发送新短信。'),

			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, '发送短信'),
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title' }, '收件人号码'),
					E('div', { 'class': 'cbi-value-field' }, [this._numInput])
				]),
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title' }, '短信内容'),
					E('div', { 'class': 'cbi-value-field' }, [
						this._textInput,
						E('div', { 'style': 'margin-top:6px;display:flex;align-items:center;' }, [
							E('button', {
								'class': 'cbi-button cbi-button-apply',
								'click': ui.createHandlerFn(this, 'onSendSms')
							}, '发送短信'),
							this._charCount
						])
					])
				])
			]),

			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:10px;' }, [
					E('h3', { 'style': 'margin:0;' }, '短信列表'),
					E('div', { 'style': 'display:flex;align-items:center;gap:12px;flex-wrap:wrap;' }, [
						storeSelect,
						E('label', { 'style': 'display:inline-flex;align-items:center;gap:4px;cursor:pointer;' }, [
							inboxCheck,
							E('span', {}, '仅显示收件箱')
						]),
						E('button', {
							'class': 'cbi-button cbi-button-action',
							'click': ui.createHandlerFn(this, 'reloadList')
						}, '刷新列表')
					])
				]),
				this._listContainer
			])
		]);
	}
});
