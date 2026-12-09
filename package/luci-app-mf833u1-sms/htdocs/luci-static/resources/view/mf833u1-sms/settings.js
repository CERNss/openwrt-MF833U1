'use strict';
'require view';
'require form';
'require uci';
'require rpc';
'require ui';

var callTestPush = rpc.declare({
	object: 'luci.mf833u1-sms',
	method: 'test_push',
	params: ['target'],
	expect: {}
});

var callServiceAction = rpc.declare({
	object: 'luci.mf833u1-sms',
	method: 'service_action',
	params: ['action'],
	expect: {}
});

function showTestResults(title, res) {
	if (!res || !res.results || !res.results.length) {
		ui.addNotification(null, E('p', {}, (res && res.error) || '推送测试失败，请确认配置已“保存并应用”。'), 'danger');
		return;
	}
	var items = res.results.map(function(r) {
		return E('li', { 'style': 'margin:4px 0;' }, [
			E('strong', { 'style': 'color:' + (r.ok ? '#2e9e5b' : '#d9534f') }, r.ok ? '[成功] ' : '[失败] '),
			E('span', {}, r.name + ' (' + r.type + ')' + (r.error ? '：' + r.error : ''))
		]);
	});
	ui.showModal(title, [
		E('ul', { 'style': 'padding-left:18px;' }, items),
		E('div', { 'class': 'right' }, [
			E('button', {
				'class': 'cbi-button cbi-button-action',
				'click': ui.hideModal
			}, '关闭')
		])
	]);
}

var TYPE_LABELS = {
	feishu: '飞书机器人',
	telegram: 'Telegram Bot',
	bark: 'Bark (iOS)',
	dingtalk: '钉钉机器人',
	generic: '通用 Webhook'
};

return view.extend({
	load: function() {
		return uci.load('mf833u1-sms');
	},

	render: function() {
		var m, s, o;

		m = new form.Map(
			'mf833u1-sms',
			'MF833U1 短信转发设置',
			'支持同时启用多个推送通道（飞书 / Telegram / Bark / 钉钉 / 通用 Webhook），各通道独立重试互不阻塞。修改参数后请先点击右下角“保存并应用”，再点击“测试推送”。'
		);

		// --- 1. Global Settings ---
		s = m.section(form.NamedSection, 'main', 'global', '全局设置');
		s.anonymous = false;
		s.addremove = false;

		o = s.option(form.Flag, 'enabled', '启用短信转发服务');
		o.rmempty = false;
		o.default = '0';

		o = s.option(form.Value, 'host', 'MF833U1 管理 IP');
		o.datatype = 'host';
		o.default = '192.168.0.1';
		o.rmempty = false;
		o.description = '出厂默认 192.168.0.1（请求棒子时已内置绕过代理直连）。';

		o = s.option(form.Value, 'device_name', '设备标签');
		o.default = 'MF833U1';
		o.placeholder = 'MF833U1';
		o.description = '显示在通知标题前缀中，方便多卡/多棒子区分。';

		o = s.option(form.ListValue, 'store', '读取存储位置');
		o.value('all', '全部（机身 NV + SIM 卡）');
		o.value('nv', '仅机身存储 (NV)');
		o.value('sim', '仅 SIM 卡');
		o.default = 'all';

		o = s.option(form.Flag, 'inbox_only', '仅转发收件箱短信');
		o.rmempty = false;
		o.default = '1';
		o.description = '过滤发件箱、发送失败记录与草稿（仅转发 tag 0/1）。';

		o = s.option(form.Value, 'interval', '轮询间隔（秒）');
		o.datatype = 'range(2,3600)';
		o.default = '10';
		o.placeholder = '10';

		o = s.option(form.Value, 'timeout', 'HTTP 请求超时（秒）');
		o.datatype = 'range(2,60)';
		o.default = '8';
		o.placeholder = '8';

		o = s.option(form.Flag, 'skip_existing', '首次启动跳过历史旧短信');
		o.rmempty = false;
		o.default = '1';
		o.description = '仅在去重状态文件不存在时生效；后续 R2S 重启仍会自动补推停机期间的新短信。';

		o = s.option(form.Flag, 'auto_delete', '推送成功后自动删除短信');
		o.rmempty = false;
		o.default = '0';
		o.description = '仅当所有已启用通道全部发送成功后，才从棒子删除该条短信（防 SIM/机身爆仓）。';

		o = s.option(form.Flag, 'include_meta', '通知正文附带元信息');
		o.rmempty = false;
		o.default = '1';
		o.description = '附带发件人、接收时间、存储位置等信息。';

		o = s.option(form.Flag, 'extract_code', '自动提取 4~8 位验证码');
		o.rmempty = false;
		o.default = '1';
		o.description = '在通知标题中高亮验证码，并配合 Bark 自动复制到剪贴板。';

		o = s.option(form.Value, 'state_file', '去重状态文件路径');
		o.default = '/etc/mf833u1-sms/seen.json';
		o.placeholder = '/etc/mf833u1-sms/seen.json';
		o.description = '原子写入 JSON，仅在收到新短信时写盘，不损耗 R2S TF 卡。';

		o = s.option(form.Button, '_test_all', '测试所有已启用通道');
		o.inputtitle = '发送测试短信（全部已启用通道）';
		o.inputstyle = 'positive';
		o.onclick = function() {
			return callTestPush('').then(function(res) {
				showTestResults('全通道推送测试结果', res);
			});
		};

		o = s.option(form.Button, '_restart_svc', '服务控制');
		o.inputtitle = '立即重启转发服务';
		o.inputstyle = 'action';
		o.onclick = function() {
			return callServiceAction('restart').then(function(res) {
				if (res && res.ok) {
					ui.addNotification(null, E('p', {}, 'mf833u1-sms 服务已重启。'), 'info');
				} else {
					ui.addNotification(null, E('p', {}, '重启失败：' + ((res && (res.error || res.stderr)) || '未知错误')), 'danger');
				}
			});
		};

		// --- 2. Push Targets Grid ---
		s = m.section(form.GridSection, 'target', '推送通道列表');
		s.anonymous = false;
		s.addremove = true;
		s.nodescriptions = true;
		s.modaltitle = function(section_id) {
			return '编辑推送通道：' + section_id;
		};

		o = s.option(form.Flag, 'enabled', '启用');
		o.rmempty = false;
		o.default = '0';
		o.editable = true;

		o = s.option(form.ListValue, 'type', '平台类型');
		o.value('feishu', '飞书机器人');
		o.value('telegram', 'Telegram Bot');
		o.value('bark', 'Bark (iOS)');
		o.value('dingtalk', '钉钉机器人');
		o.value('generic', '通用 Webhook');
		o.default = 'feishu';
		o.rmempty = false;
		o.textvalue = function(section_id) {
			var v = uci.get('mf833u1-sms', section_id, 'type') || 'generic';
			return TYPE_LABELS[v] || v;
		};

		o = s.option(form.DummyValue, '_summary', '目标地址 / 摘要');
		o.modalonly = false;
		o.textvalue = function(section_id) {
			var t = uci.get('mf833u1-sms', section_id, 'type') || 'generic';
			var summary = '';
			if (t === 'telegram') {
				var chat = uci.get('mf833u1-sms', section_id, 'chat_id') || '';
				var base = uci.get('mf833u1-sms', section_id, 'api_base') || 'https://api.telegram.org';
				summary = chat ? ('Chat ' + chat + ' @ ' + base) : (uci.get('mf833u1-sms', section_id, 'url') || '未配置');
			} else if (t === 'bark') {
				var srv = uci.get('mf833u1-sms', section_id, 'server') || 'https://api.day.app';
				var key = uci.get('mf833u1-sms', section_id, 'key') || '';
				summary = key ? (srv + '/' + key.slice(0, 6) + '***') : (uci.get('mf833u1-sms', section_id, 'url') || '未配置');
			} else {
				var url = uci.get('mf833u1-sms', section_id, 'url') || '';
				summary = url ? (url.length > 48 ? url.slice(0, 48) + '…' : url) : '未配置';
			}
			return summary;
		};

		o = s.option(form.Button, '_test_one', '单通道测试');
		o.modalonly = false;
		o.inputtitle = '测试';
		o.inputstyle = 'action';
		o.onclick = function(_ev, section_id) {
			return callTestPush(section_id).then(function(res) {
				showTestResults('单通道测试：' + section_id, res);
			});
		};

		// --- Modal-only detailed fields ---
		// Shared Webhook URL (Feishu / DingTalk / Generic / optional Telegram or Bark full URL)
		o = s.option(form.Value, 'url', 'Webhook URL');
		o.modalonly = true;
		o.depends('type', 'feishu');
		o.depends('type', 'dingtalk');
		o.depends('type', 'generic');
		o.placeholder = 'https://...';

		// Feishu / DingTalk secret
		o = s.option(form.Value, 'secret', '加签密钥 (Secret)');
		o.modalonly = true;
		o.password = true;
		o.depends('type', 'feishu');
		o.depends('type', 'dingtalk');
		o.description = '可选。飞书勾选“签名校验”或钉钉勾选“加签” (SEC...) 时填写。';

		// Telegram fields
		o = s.option(form.Value, 'bot_token', 'Bot Token');
		o.modalonly = true;
		o.password = true;
		o.depends('type', 'telegram');
		o.placeholder = '123456789:ABCDEF...';

		o = s.option(form.Value, 'chat_id', 'Chat ID');
		o.modalonly = true;
		o.depends('type', 'telegram');
		o.placeholder = '123456789 或 -100...';

		o = s.option(form.Value, 'api_base', 'Telegram API 地址');
		o.modalonly = true;
		o.depends('type', 'telegram');
		o.default = 'https://api.telegram.org';
		o.placeholder = 'https://api.telegram.org';
		o.description = '可替换为自建 Cloudflare Worker 反代域名。';

		// Bark fields
		o = s.option(form.Value, 'server', 'Bark 服务器地址');
		o.modalonly = true;
		o.depends('type', 'bark');
		o.default = 'https://api.day.app';
		o.placeholder = 'https://api.day.app';

		o = s.option(form.Value, 'key', 'Bark Device Key');
		o.modalonly = true;
		o.password = true;
		o.depends('type', 'bark');

		o = s.option(form.Value, 'group', '通知分组 (Group)');
		o.modalonly = true;
		o.depends('type', 'bark');
		o.default = 'MF833U1';
		o.placeholder = 'MF833U1';

		o = s.option(form.ListValue, 'level', '通知级别 (Level)');
		o.modalonly = true;
		o.depends('type', 'bark');
		o.value('timeSensitive', 'timeSensitive（时效性，验证码推荐）');
		o.value('active', 'active（普通）');
		o.value('passive', 'passive（静默）');
		o.default = 'timeSensitive';

		o = s.option(form.Value, 'sound', '提示音 (Sound)');
		o.modalonly = true;
		o.depends('type', 'bark');
		o.placeholder = '留空使用默认铃声';

		o = s.option(form.Flag, 'auto_copy', '自动复制验证码 (autoCopy)');
		o.modalonly = true;
		o.depends('type', 'bark');
		o.rmempty = false;
		o.default = '1';

		// Generic Webhook Bearer Token
		o = s.option(form.Value, 'bearer_token', 'Bearer Token');
		o.modalonly = true;
		o.password = true;
		o.depends('type', 'generic');
		o.description = '可选。将以 Authorization: Bearer <token> 发送。';

		// Shared Proxy
		o = s.option(form.Value, 'proxy', '代理地址 (Proxy)');
		o.modalonly = true;
		o.placeholder = 'http://127.0.0.1:7890 或 socks5h://127.0.0.1:1080';
		o.description = '可选。若 R2S 已开透明代理留空即可；SOCKS 代理自动走 curl。';

		return m.render();
	}
});
