'use strict';
'require view';
'require form';
'require uci';
'require view.mf833u1-sms.common as mf';

var el = mf.el;

var callTestPush = mf.declare('test_push', ['target'], 60);
var callServiceAction = mf.declare('service_action', ['action'], 30);

var TYPE_LABELS = {
	feishu: '飞书机器人',
	telegram: 'Telegram Bot',
	bark: 'Bark (iOS)',
	dingtalk: '钉钉机器人',
	generic: '通用 Webhook',
	sms: '短信转发 (手机号)'
};

var ROUTE_LABELS = {
	auto: '默认路由',
	wan: '仅宽带 WAN',
	wwan4g: '4G 流量卡',
	wan_fallback_4g: '宽带优先 / 4G 兜底'
};

function targetSummary(section_id) {
	var t = uci.get('mf833u1-sms', section_id, 'type') || 'generic';
	var summary;
	if (t === 'sms') {
		var phone = uci.get('mf833u1-sms', section_id, 'phone') || '';
		var tpl = uci.get('mf833u1-sms', section_id, 'sms_template') || 'compact';
		summary = phone ? ('→ ' + phone + (tpl === 'full' ? '（完整）' : '（精简）')) : '';
		return summary;
	}
	if (t === 'telegram') {
		var chat = uci.get('mf833u1-sms', section_id, 'chat_id') || '';
		var base = uci.get('mf833u1-sms', section_id, 'api_base') || 'https://api.telegram.org';
		summary = chat ? ('Chat ' + chat + ' @ ' + base) : (uci.get('mf833u1-sms', section_id, 'url') || '');
	} else if (t === 'bark') {
		var srv = uci.get('mf833u1-sms', section_id, 'server') || 'https://api.day.app';
		var key = uci.get('mf833u1-sms', section_id, 'key') || '';
		summary = key ? (srv + '/' + key.slice(0, 6) + '***') : (uci.get('mf833u1-sms', section_id, 'url') || '');
	} else {
		var url = uci.get('mf833u1-sms', section_id, 'url') || '';
		summary = url.length > 48 ? url.slice(0, 48) + '…' : url;
	}
	var rt = uci.get('mf833u1-sms', section_id, 'route') || '';
	if (summary && rt && ROUTE_LABELS[rt])
		summary += '  [' + ROUTE_LABELS[rt] + ']';
	return summary;
}

return view.extend({
	load: function() {
		return Promise.all([uci.load('mf833u1-sms'), mf.ensureStyle()]);
	},

	renderHeader: function() {
		var targets = uci.sections('mf833u1-sms', 'target') || [];
		var enabled = targets.filter(function(s) { return s.enabled === '1'; });
		var svcOn = uci.get('mf833u1-sms', 'main', 'enabled') === '1';

		return el('div', { 'class': 'mf-hero' }, [
			el('div', { 'class': 'mf-hero-main' }, [
				el('h2', { 'class': 'mf-hero-title' }, [
					'短信转发设置',
					mf.pill(svcOn ? '转发已启用' : '转发未启用', svcOn ? 'ok' : 'muted')
				]),
				el('div', { 'class': 'mf-hero-sub' }, [
					el('span', { 'class': 'mf-muted' }, '支持同时推送到多个通道，各通道独立重试互不阻塞。修改后先「保存并应用」，再测试推送。')
				]),
				el('div', { 'class': 'mf-chips', 'style': 'margin-top:4px' }, enabled.length
					? [el('span', { 'class': 'mf-small mf-muted' }, '已启用 ' + enabled.length + ' / ' + targets.length + '：')].concat(enabled.map(function(s) {
						return el('span', { 'class': 'mf-row', 'style': 'gap:4px' }, [mf.typeBadge(s.type || 'generic'), el('span', { 'class': 'mf-small' }, s['.name'])]);
					}))
					: [el('span', { 'class': 'mf-small mf-tone-warn' }, targets.length ? '所有通道均未启用' : '尚未添加推送通道，请在下方「推送通道」中添加')])
			]),
			el('div', { 'class': 'mf-hero-actions' }, [
				mf.btn('测试所有已启用通道', {
					kind: 'positive',
					click: function() {
						return callTestPush('').then(function(res) {
							mf.showPushResults('全通道推送测试结果', res);
						});
					}
				}),
				mf.btn('重启转发服务', {
					kind: 'action',
					click: function() {
						return callServiceAction('restart').then(function(res) {
							if (res && res.ok)
								mf.notify('mf833u1-sms 服务已重启');
							else
								mf.notify('重启失败：' + mf.errText(res), 'danger');
						});
					}
				})
			])
		]);
	},

	render: function() {
		var self = this;
		var m, s, o;

		m = new form.Map('mf833u1-sms', '', '');

		/* ---------- 1. Global settings (tabbed) ---------- */
		s = m.section(form.NamedSection, 'main', 'global', '全局设置');
		s.anonymous = false;
		s.addremove = false;

		s.tab('basic', '基础设置');
		s.tab('advanced', '过滤与存储');

		/* basic */
		o = s.taboption('basic', form.Flag, 'enabled', '启用短信转发服务');
		o.rmempty = false;
		o.default = '0';

		o = s.taboption('basic', form.Value, 'host', 'MF833U1 管理 IP');
		o.datatype = 'host';
		o.default = '192.168.0.1';
		o.rmempty = false;
		o.description = '出厂默认 192.168.0.1（请求棒子时已内置绕过代理直连）。';

		o = s.taboption('basic', form.Value, 'device_name', '设备标签');
		o.default = 'MF833U1';
		o.placeholder = 'MF833U1';
		o.description = '显示在通知标题前缀中，方便多卡 / 多棒子区分。';

		o = s.taboption('basic', form.Value, 'interval', '轮询间隔（秒）');
		o.datatype = 'range(2,3600)';
		o.default = '10';
		o.placeholder = '10';

		o = s.taboption('basic', form.ListValue, 'push_route', 'HTTP 推送出口线路');
		o.value('auto', '跟随系统默认路由（默认）');
		o.value('wan', '仅走有线宽带 WAN（严防消耗 4G 流量）');
		o.value('wwan4g', '强制走 4G 流量卡 (wwan4g)（仅短信模式也可直出）');
		o.value('wan_fallback_4g', '宽带优先，断网自动切 4G 流量卡兜底');
		o.default = 'auto';
		o.description = '控制飞书 / Telegram / Bark / 钉钉 / Webhook 推送走的出口网卡；单通道可在编辑弹窗中单独覆盖。「短信转发 (手机号)」直接经棒子发短信，不走流量。';

		o = s.taboption('basic', form.Flag, 'extract_code', '自动提取 4~8 位验证码');
		o.rmempty = false;
		o.default = '1';
		o.description = '在通知标题中高亮验证码，并配合 Bark 自动复制到剪贴板。';

		o = s.taboption('basic', form.Flag, 'include_meta', '通知正文附带元信息');
		o.rmempty = false;
		o.default = '1';
		o.description = '附带发件人、接收时间、存储位置等信息。';

		/* advanced: filter & storage */
		o = s.taboption('advanced', form.ListValue, 'store', '读取存储位置');
		o.value('all', '全部（机身 NV + SIM 卡）');
		o.value('nv', '仅机身存储 (NV)');
		o.value('sim', '仅 SIM 卡');
		o.default = 'all';

		o = s.taboption('advanced', form.Flag, 'inbox_only', '仅转发收件箱短信');
		o.rmempty = false;
		o.default = '1';
		o.description = '过滤发件箱、发送失败记录与草稿（仅转发 tag 0/1）。';

		o = s.taboption('advanced', form.Flag, 'skip_existing', '首次启动跳过历史旧短信');
		o.rmempty = false;
		o.default = '1';
		o.description = '仅在去重状态文件不存在时生效；后续 R2S 重启仍会自动补推停机期间的新短信。';

		o = s.taboption('advanced', form.Flag, 'auto_delete', '推送成功后自动删除短信');
		o.rmempty = false;
		o.default = '0';
		o.description = '仅当所有已启用通道全部发送成功后，才从棒子删除该条短信（防 SIM / 机身爆仓）。';

		o = s.taboption('advanced', form.Value, 'timeout', 'HTTP 请求超时（秒）');
		o.datatype = 'range(2,60)';
		o.default = '8';
		o.placeholder = '8';

		o = s.taboption('advanced', form.Value, 'state_file', '去重状态文件路径');
		o.default = '/etc/mf833u1-sms/seen.json';
		o.placeholder = '/etc/mf833u1-sms/seen.json';
		o.description = '原子写入 JSON，仅在收到新短信时写盘，不损耗 R2S TF 卡。';

		/* ---------- 2. Push targets grid ---------- */
		s = m.section(form.GridSection, 'target', '推送通道');
		s.anonymous = false;
		s.addremove = true;
		s.nodescriptions = true;
		s.addbtntitle = '添加通道';
		s.modaltitle = function(section_id) {
			return '编辑推送通道：' + section_id;
		};

		o = s.option(form.Flag, 'enabled', '启用');
		o.rmempty = false;
		o.default = '0';
		o.editable = true;

		o = s.option(form.ListValue, 'type', '平台类型');
		o.value('feishu', TYPE_LABELS.feishu);
		o.value('telegram', TYPE_LABELS.telegram);
		o.value('bark', TYPE_LABELS.bark);
		o.value('dingtalk', TYPE_LABELS.dingtalk);
		o.value('generic', TYPE_LABELS.generic);
		o.value('sms', TYPE_LABELS.sms);
		o.default = 'feishu';
		o.rmempty = false;
		/* Cells are wrapped in their own .mf-app so styling never leaks into the native form */
		o.textvalue = function(section_id) {
			return el('span', { 'class': 'mf-app' }, mf.typeBadge(uci.get('mf833u1-sms', section_id, 'type') || 'generic'));
		};

		o = s.option(form.DummyValue, '_summary', '目标地址 / 摘要');
		o.modalonly = false;
		o.textvalue = function(section_id) {
			var summary = targetSummary(section_id);
			return el('span', { 'class': 'mf-app' }, summary
				? el('span', { 'class': 'mf-summary-text' }, summary)
				: el('span', { 'class': 'mf-small mf-tone-warn' }, '未配置'));
		};

		o = s.option(form.Button, '_test_one', '单通道测试');
		o.modalonly = false;
		o.inputtitle = '测试';
		o.inputstyle = 'action';
		o.onclick = function(_ev, section_id) {
			return callTestPush(section_id).then(function(res) {
				mf.showPushResults('单通道测试结果', res);
			});
		};

		/* --- modal-only detailed fields --- */
		o = s.option(form.Value, 'url', 'Webhook URL');
		o.modalonly = true;
		o.depends('type', 'feishu');
		o.depends('type', 'dingtalk');
		o.depends('type', 'generic');
		o.placeholder = 'https://...';

		o = s.option(form.Value, 'secret', '加签密钥 (Secret)');
		o.modalonly = true;
		o.password = true;
		o.depends('type', 'feishu');
		o.depends('type', 'dingtalk');
		o.description = '可选。飞书勾选“签名校验”或钉钉勾选“加签” (SEC...) 时填写。';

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

		o = s.option(form.Value, 'bearer_token', 'Bearer Token');
		o.modalonly = true;
		o.password = true;
		o.depends('type', 'generic');
		o.description = '可选。将以 Authorization: Bearer <token> 发送。';

		o = s.option(form.Value, 'phone', '目标手机号');
		o.modalonly = true;
		o.depends('type', 'sms');
		o.placeholder = '13800138000（多个可用逗号分隔）';
		o.description = '收到短信后直接由 MF833U1 发送短信转发至此号码，无需宽带与流量（会产生运营商短信费；内置防自发循环保护）。';

		o = s.option(form.ListValue, 'sms_template', '短信转发格式');
		o.modalonly = true;
		o.depends('type', 'sms');
		o.value('compact', '精简模式（尽量压在 1 条短信内，推荐）');
		o.value('full', '完整模式（含发件时间与存储位置）');
		o.default = 'compact';

		o = s.option(form.ListValue, 'route', '出口线路');
		o.modalonly = true;
		o.depends('type', 'feishu');
		o.depends('type', 'telegram');
		o.depends('type', 'bark');
		o.depends('type', 'dingtalk');
		o.depends('type', 'generic');
		o.value('', '跟随全局设置');
		o.value('auto', '跟随系统默认路由');
		o.value('wan', '仅走有线宽带 WAN');
		o.value('wwan4g', '强制走 4G 流量卡 (wwan4g)');
		o.value('wan_fallback_4g', '宽带优先，断网自动切 4G 兜底');
		o.default = '';
		o.description = '可单独为该通道指定出口网卡；即使首页处于「仅短信防偷跑」模式，选择 4G 流量卡也能仅让推送本身走 4G 发出。';

		o = s.option(form.Value, 'proxy', '代理地址 (Proxy)');
		o.modalonly = true;
		o.depends('type', 'feishu');
		o.depends('type', 'telegram');
		o.depends('type', 'bark');
		o.depends('type', 'dingtalk');
		o.depends('type', 'generic');
		o.placeholder = 'http://127.0.0.1:7890 或 socks5h://127.0.0.1:1080';
		o.description = '可选。若 R2S 已开透明代理留空即可；SOCKS 代理自动走 curl（强制走 4G 流量卡时将忽略 127.0.0.1 本地代理）。';

		/* Only the header lives inside .mf-app; the native LuCI Map stays outside
		 * so none of the dashboard CSS can affect form widgets. */
		return m.render().then(function(mapEl) {
			return el('div', {}, [
				mf.root('mf-settings', [self.renderHeader()]),
				mapEl
			]);
		});
	}
});
