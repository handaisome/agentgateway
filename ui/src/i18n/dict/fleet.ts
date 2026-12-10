/** Chinese translations for the Fleet Playground (A2A agent fleet) page. */
export const fleetZh: Record<string, string> = {
	// ---- page header ----
	'fleet.page.title': 'A2A 演练场',
	'fleet.page.description':
		'连接 agent 舰队注册中心（registry），查看各站点 agent 在线状态，经网关或直连派发 A2A 任务并监控执行。',

	// ---- registry connection ----
	'fleet.registry.url': 'Registry 地址',
	'fleet.registry.token': 'Registry Token',
	'fleet.registry.autoRefresh': '自动刷新',
	'fleet.registry.refresh': '刷新',
	'fleet.registry.connected': '已连接，{count} 个 agent',
	'fleet.registry.loadFailed': '加载失败',
	'fleet.registry.urlPlaceholder': 'http://192.168.0.253:8700',
	'fleet.registry.urlEmpty': '请先填写 registry 地址。',

	// ---- filters ----
	'fleet.filter.site': '站点',
	'fleet.filter.capability': '能力',
	'fleet.filter.all': '全部',

	// ---- agent list ----
	'fleet.agents.title': 'Agent 舰队',
	'fleet.agents.empty': '暂无 agent',
	'fleet.agents.emptyHint': '确认 registry 地址正确，且各站点 runner 已启动并注册。',
	'fleet.agent.load': '负载',
	'fleet.agent.route': '路由',
	'fleet.agent.heartbeat': '心跳',
	'fleet.agent.card': '卡片',
	'fleet.agent.dispatch': '派发',

	// ---- agent status ----
	'fleet.status.online': '在线',
	'fleet.status.draining': '排空中',
	'fleet.status.paused': '已暂停',
	'fleet.status.offline': '离线',

	// ---- agent card ----
	'fleet.card.title': 'Agent Card',
	'fleet.card.load': '加载 Agent Card',
	'fleet.card.loading': '加载中…',
	'fleet.card.error': '卡片加载失败',
	'fleet.card.skills': '技能',

	// ---- dispatch ----
	'fleet.dispatch.title': '任务派发',
	'fleet.dispatch.agent': '目标 Agent',
	'fleet.dispatch.mode': '路径',
	'fleet.dispatch.mode.gateway': '经网关',
	'fleet.dispatch.mode.direct': '直连 Runner',
	'fleet.dispatch.skill': '技能',
	'fleet.dispatch.skillAuto': '自动（第一个适配器）',
	'fleet.dispatch.prompt': '任务内容',
	'fleet.dispatch.promptPlaceholder': '描述要执行的编码任务，例如：修复登录页的样式错位并提交。',
	'fleet.dispatch.send': '发送任务',
	'fleet.dispatch.sending': '发送中…',
	'fleet.dispatch.needAgent': '请先在左侧 fleet 列表选择一个 agent 并点「派发」。',
	'fleet.dispatch.needPrompt': '任务内容不能为空。',
	'fleet.dispatch.needGatewayUrl':
		'该 agent 没有网关入口 URL（registry 未配置 GATEWAY_ENTRY_URLS），请改用「直连 Runner」或补充配置。',
	'fleet.dispatch.gatewayOnly': '仅在线 agent 可派发。',

	// ---- task monitor ----
	'fleet.tasks.title': '任务监控',
	'fleet.tasks.empty': '暂无任务',
	'fleet.tasks.emptyHint': '派发任务后，这里实时显示状态流转与产物。',
	'fleet.tasks.clear': '清空',
	'fleet.tasks.state.submitted': '已提交',
	'fleet.tasks.state.working': '执行中',
	'fleet.tasks.state.input-required': '等待输入',
	'fleet.tasks.state.completed': '完成',
	'fleet.tasks.state.failed': '失败',
	'fleet.tasks.state.canceled': '已取消',
	'fleet.tasks.elapsed': '用时',
	'fleet.tasks.cancel': '取消任务',
	'fleet.tasks.artifact': '产物',
	'fleet.tasks.noArtifact': '（无产物）',
	'fleet.tasks.error': '错误',
	'fleet.tasks.pollFailed': '轮询失败',
	'fleet.tasks.viaGateway': '经网关',
	'fleet.tasks.viaDirect': '直连',
	'fleet.tasks.secondsAgo': '{n}s 前',
	'fleet.tasks.runningSeconds': '已运行 {n}s',
	'fleet.rawJson': '原始 JSON',

	// ---- agent management page ----
	'fleet.agentsPage.title': 'Agent 管理',
	'fleet.agentsPage.description':
		'查看与管理所有已接入 agent：状态、站点、负载、健康度与网关路由；支持 runner 与静态外部 A2A 服务（新增/暂停/恢复/注销），并为新机器生成接入命令。',
	'fleet.agentsPage.total': '共 {n} 个',
	'fleet.agentsPage.search': '搜索 ID / 名称',
	'fleet.agentsPage.lease': '租约',
	'fleet.agentsPage.tokenNeeded': '写操作需要 Registry Token（请在上方连接设置中填写）。',
	'fleet.agentsPage.col.agent': 'Agent',
	'fleet.agentsPage.col.status': '状态',
	'fleet.agentsPage.col.capabilities': '能力',
	'fleet.agentsPage.col.health': '健康',
	'fleet.agentsPage.col.route': '网关路由',
	'fleet.agentsPage.col.actions': '操作',
	'fleet.agentsPage.action.details': '详情',
	'fleet.agentsPage.action.pause': '暂停',
	'fleet.agentsPage.action.resume': '恢复',
	'fleet.agentsPage.action.deregister': '注销',
	'fleet.agentsPage.action.cancel': '取消',
	'fleet.agentsPage.pauseConfirm': '暂停该 agent？',
	'fleet.agentsPage.pauseConfirmHint':
		'暂停后将退出发现列表并摘除网关路由；runner 仍会心跳保活，随时可一键恢复。',
	'fleet.agentsPage.resumeConfirm': '恢复该 agent？',
	'fleet.agentsPage.resumeConfirmHint': '恢复后重新进入发现列表并重推网关路由。',
	'fleet.agentsPage.deregisterConfirm': '注销该 agent？',
	'fleet.agentsPage.deregisterConfirmHint':
		'路由会立即摘除。注意：runner 若仍存活会在约 10 秒内自动重新注册，此操作仅用于清理已停止的 runner。',
	'fleet.agentsPage.detail.name': '名称',
	'fleet.agentsPage.detail.registeredAt': '注册时间',
	'fleet.agentsPage.detail.noEntry': '（该站点未配置 GATEWAY_ENTRY_URLS）',
	'fleet.agentsPage.detail.goPlayground': '去演练场派发',

	// ---- add static agent ----
	'fleet.agentsPage.add.button': '新增 Agent',
	'fleet.agentsPage.add.title': '新增静态 Agent',
	'fleet.agentsPage.add.desc':
		'注册一个已在运行的外部 A2A 服务（无需 runner 进程）。静态 agent 免心跳租约：保持在线直到被暂停或注销；registry 会周期探测其 Agent Card 作为存活参考。CLI agent 机器请改用「接入新机器」。',
	'fleet.agentsPage.add.submit': '注册',
	'fleet.agentsPage.add.idPlaceholder': '如 dsh-prod-01',
	'fleet.agentsPage.add.idInvalid': 'ID 必须为小写字母/数字/短横线（1-63 位）。',
	'fleet.agentsPage.add.endpointHint': '网关可达的 host:port，例如 192.168.0.20:8080',
	'fleet.agentsPage.add.endpointInvalid': 'Endpoint 必须是 host:port 格式。',
	'fleet.agentsPage.add.capsPlaceholder': '逗号分隔的技能名，如 coding,dsh',

	// ---- runner onboarding guide ----
	'fleet.agentsPage.guide.button': '接入新机器',
	'fleet.agentsPage.guide.title': '接入新 runner 机器',
	'fleet.agentsPage.guide.desc':
		'为目标机器生成 runner 配置与启动命令。runner 启动后自注册并心跳保活，无需在本页手动登记。',
	'fleet.agentsPage.guide.adapter.claude': 'Claude Code (claude -p)',
	'fleet.agentsPage.guide.adapter.codex': 'Codex (codex exec)',
	'fleet.agentsPage.guide.adapter.command': '自定义命令',
	'fleet.agentsPage.guide.adapter.mock': 'Mock（测试）',
	'fleet.agentsPage.guide.command': '命令程序，如 dsh',
	'fleet.agentsPage.guide.config': 'runner-config.json（保存为目标机器上的同名文件）',
	'fleet.agentsPage.guide.commands': '启动命令（在目标机器执行）',
	'fleet.agentsPage.guide.hint':
		'注意：endpoint 必须是网关可达的 host:port；配置已嵌入上方连接的 token；生产环境建议用 launchd/systemd 包装常驻。',
	'fleet.agentsPage.action.close': '关闭',

	// ---- static / probe ----
	'fleet.agentsPage.staticTag': '静态',
	'fleet.agentsPage.probe.label': 'Card 探测',
	'fleet.agentsPage.probe.pending': '探测：等待中',
	'fleet.agentsPage.probe.ok': '探测：正常',
	'fleet.agentsPage.probe.fail': '探测：不通',
	'fleet.agentsPage.pauseConfirmHintStatic': '暂停后退出发现列表并摘除网关路由；随时可一键恢复。',
	'fleet.agentsPage.deregisterConfirmHintStatic':
		'路由立即摘除，记录从发现列表移除；需要时可在本页重新注册。'
};
