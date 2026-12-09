/** Chinese translations for TrafficGateways, TrafficListeners and McpPlayground pages. */
export const trafficNetZh: Record<string, string> = {
	// ---- TrafficGateways page: header and banners ----
	'trafficGateways.page.title': '网关实例',
	'trafficGateways.page.description': '配置具名网关监听器，供 LLM、MCP、UI 和路由挂载。',
	'trafficGateways.page.addGateway': '添加网关',

	'trafficGateways.status.saveFailed': '保存失败',
	'trafficGateways.status.configurationSaved': '配置已保存',
	'trafficGateways.status.loading': '正在加载网关',
	'trafficGateways.status.apiUnavailable': '配置 API 不可用',

	'trafficGateways.legacyBinds.title': '检测到旧版 binds 配置',
	'trafficGateways.legacyBinds.review': '查看迁移',
	'trafficGateways.legacyBinds.bodyFirst': '此配置使用旧版',
	'trafficGateways.legacyBinds.bodyMiddle': '，且没有',
	'trafficGateways.legacyBinds.bodyLast': '。建议将监听器归属迁移到',

	'trafficGateways.hidden.title': '网关已隐藏',
	'trafficGateways.hidden.description': '你的权限不包含查看流量网关。',

	'trafficGateways.empty.title': '尚未配置网关',
	'trafficGateways.empty.description': '添加具名网关后，才能挂载 LLM、MCP、UI 或路由。',

	'trafficGateways.migrate.title': '迁移 binds 到网关',

	'trafficGateways.common.period': '。',

	// ---- TrafficGateways page: gateway cards ----
	'trafficGateways.card.port': '端口 {port}',
	'trafficGateways.card.portUnset': '未设置',
	'trafficGateways.card.namedListeners': '，{count} 个具名监听器',
	'trafficGateways.card.policies': '，{count} 条策略',
	'trafficGateways.tag.plain': '明文',

	'trafficGateways.table.name': '名称',
	'trafficGateways.table.hostname': '主机名',
	'trafficGateways.table.protocol': '协议',
	'trafficGateways.table.policies': '策略',

	'trafficGateways.actions.addListener': '添加监听器',
	'trafficGateways.actions.editGateway': '编辑网关',
	'trafficGateways.actions.fileOwnedEditGateway': '文件所属的网关需在原始配置中编辑',
	'trafficGateways.actions.deleteGateway': '删除网关',
	'trafficGateways.actions.fileOwnedDeleteGateway': '文件所属的网关不能在此删除',
	'trafficGateways.actions.editListener': '编辑监听器',
	'trafficGateways.actions.fileOwnedEditListener': '文件所属的监听器需在原始配置中编辑',
	'trafficGateways.actions.deleteListener': '删除监听器',
	'trafficGateways.actions.fileOwnedDeleteListener': '文件所属的监听器不能在此删除',

	// ---- TrafficGateways page: gateway editor drawer ----
	'trafficGateways.editor.diffTitle': '网关配置对比',
	'trafficGateways.editor.saveLabel': '保存网关',
	'trafficGateways.editor.nameLabel': '名称',
	'trafficGateways.editor.nameTooltip': '特性和路由通过名称引用本网关。',
	'trafficGateways.editor.portLabel': '端口',
	'trafficGateways.editor.defaultGateway': '默认网关',
	'trafficGateways.editor.defaultTaken': '另一个网关已是默认网关。',
	'trafficGateways.editor.defaultHint': '未显式选择网关时，已启用的流量将使用本网关。',
	'trafficGateways.editor.defaultReservedTitle': '默认名称已被占用',
	'trafficGateways.editor.defaultReservedBody': '勾选「默认网关」才能使用名称',
	'trafficGateways.editor.duplicateTitle': '网关名称已存在',
	'trafficGateways.editor.duplicateBody': '请选择唯一的网关名称。',
	'trafficGateways.editor.defaultWarnTitle': '默认网关',
	'trafficGateways.editor.defaultWarnBody': '这将使该网关成为默认网关，将影响{traffic}流量。',
	'trafficGateways.editor.defaultWarnBodyNone':
		'这将使该网关成为默认网关，目前没有已启用的流量受影响。',
	'trafficGateways.editor.protocolLabel': '协议',
	'trafficGateways.editor.multipleListeners': '多监听器',
	'trafficGateways.editor.multipleUnavailable': '配置了网关 TLS 或策略时不可用。',
	'trafficGateways.editor.multipleHint': '使用具名监听器实现按主机名的 TLS 和策略。',
	'trafficGateways.editor.policiesSection': '网关策略',

	'trafficGateways.tls.certificate': '证书',
	'trafficGateways.tls.key': '密钥',

	// ---- TrafficGateways page: listener editor drawer ----
	'trafficGateways.listenerEditor.diffTitle': '网关监听器配置对比',
	'trafficGateways.listenerEditor.saveLabel': '保存监听器',
	'trafficGateways.listenerEditor.hostnameTooltip':
		'可以是精确主机名或通配符。留空则匹配所有主机名。',
	'trafficGateways.listenerEditor.policiesSection': '监听器策略',

	// ---- TrafficListeners page: header and banners ----
	'trafficListeners.page.title': '流量监听器',
	'trafficListeners.page.description': '为通用 HTTP 和 TCP 流量配置监听端口和监听器。',
	'trafficListeners.page.readonlyDescription': '来自当前网关转储的只读监听器清单。',
	'trafficListeners.page.detectingMode': '正在检测流量配置模式',

	'trafficListeners.status.saveFailed': '保存失败',
	'trafficListeners.status.configurationSaved': '配置已保存',
	'trafficListeners.status.loading': '正在加载流量监听器',
	'trafficListeners.status.apiUnavailable': '配置 API 不可用',

	'trafficListeners.mixedRoutes.title': '{count} 个监听器混用了 HTTP 和 TCP 路由',
	'trafficListeners.mixedRoutes.body': '通过原始 YAML 编辑这些监听器，或将路由拆分到不同的监听器。',

	'trafficListeners.empty.title': '尚未配置旧版监听端口',
	'trafficListeners.empty.description': '新的 HTTP 路由配置请使用流量网关。',
	'trafficListeners.empty.manageGateways': '管理网关',

	// ---- TrafficListeners page: bind cards ----
	'trafficListeners.bind.port': '端口 {port}',
	'trafficListeners.bind.summary': '{listeners} 个监听器 · {routes} 条路由 · {backends} 个后端',
	'trafficListeners.bind.emptyTitle': '该监听端口上没有监听器',
	'trafficListeners.bind.emptyDescription': '添加监听器，才能在此端口开始匹配流量。',

	'trafficListeners.table.name': '名称',
	'trafficListeners.table.hostname': '主机名',
	'trafficListeners.table.protocol': '协议',
	'trafficListeners.table.routes': '路由',
	'trafficListeners.table.backends': '后端',

	'trafficListeners.actions.addBind': '添加监听端口',
	'trafficListeners.actions.addListener': '添加监听器',
	'trafficListeners.actions.editBind': '编辑监听端口',
	'trafficListeners.actions.deleteBind': '删除监听端口',
	'trafficListeners.actions.addRow': '添加路由',
	'trafficListeners.actions.editListener': '编辑监听器',
	'trafficListeners.actions.deleteListener': '删除监听器',

	'trafficListeners.confirm.deleteBindTitle': '删除监听端口？',
	'trafficListeners.confirm.deleteListenerTitle': '删除监听器？',
	'trafficListeners.confirm.deleteBindAction': '删除监听端口',
	'trafficListeners.confirm.deleteListenerAction': '删除监听器',
	'trafficListeners.confirm.bodyPrefix': '删除',
	'trafficListeners.confirm.questionMark': '？',
	'trafficListeners.confirm.removesListeners': '这也会移除 {count} 个监听器及其路由。',
	'trafficListeners.confirm.trafficNotServed': '使用该配置的流量将不再被服务。',

	// ---- TrafficListeners page: bind editor drawer ----
	'trafficListeners.bindEditor.title': '监听端口',
	'trafficListeners.bindEditor.configDiff': '监听端口配置对比',
	'trafficListeners.bindEditor.saveBind': '保存监听端口',
	'trafficListeners.bindEditor.portLabel': '端口',
	'trafficListeners.bindEditor.portRangeError': '端口必须在 1 到 65535 之间。',

	// ---- TrafficListeners page: listener editor drawer ----
	'trafficListeners.listenerEditor.configDiff': '监听器配置对比',
	'trafficListeners.listenerEditor.saveListener': '保存监听器',
	'trafficListeners.listenerEditor.bindLabel': '监听端口',
	'trafficListeners.listenerEditor.bindTooltip': '该监听器挂载到的监听端口。',
	'trafficListeners.listenerEditor.nameLabel': '名称',
	'trafficListeners.listenerEditor.hostnameLabel': '主机名',
	'trafficListeners.listenerEditor.hostnameTooltip':
		'可以是精确主机名或通配符。留空则匹配所有主机名。',
	'trafficListeners.listenerEditor.protocolLabel': '协议',
	'trafficListeners.listenerEditor.certificateLabel': '证书',
	'trafficListeners.listenerEditor.keyLabel': '密钥',
	'trafficListeners.listenerEditor.policiesSection': '监听器策略',

	// ---- McpPlayground page: header and banners ----
	'mcpPlayground.page.title': '工具演练场',
	'mcpPlayground.page.description': '通过 MCP 网关列出并调用工具。',

	'mcpPlayground.cors.title': '不允许浏览器访问',
	'mcpPlayground.cors.configure': '配置 CORS',
	'mcpPlayground.cors.apply': '应用 CORS',
	'mcpPlayground.cors.body':
		'将 {origin} 加入 MCP CORS 策略，并暴露 Mcp-Session-Id，以便演练场保持浏览器会话。',

	'mcpPlayground.serversHidden.title': 'MCP 服务器已隐藏',
	'mcpPlayground.serversHidden.body': '你的权限不包含查看 MCP 服务器。',

	'mcpPlayground.noServers.title': '没有 MCP 服务器',
	'mcpPlayground.noServers.body': '创建 MCP 服务器后才能测试 MCP 流量。',

	'mcpPlayground.requestFailed': 'MCP 请求失败',

	// ---- McpPlayground page: session and request controls ----
	'mcpPlayground.session.label': '会话',
	'mcpPlayground.session.initialized': '已初始化',
	'mcpPlayground.session.notInitialized': '未初始化',
	'mcpPlayground.session.reset': '重置',
	'mcpPlayground.session.initialize': '初始化',

	'mcpPlayground.endpoint.label': '端点',

	'mcpPlayground.auth.summary': '授权请求头',
	'mcpPlayground.auth.bearerLabel': 'Bearer 令牌',
	'mcpPlayground.auth.bearerPlaceholder': '可选的令牌',

	'mcpPlayground.tool.label': '工具',
	'mcpPlayground.tool.noTools': '未返回任何工具',
	'mcpPlayground.tool.initializeFirst': '请先初始化',

	'mcpPlayground.inputSchema': '输入 Schema',
	'mcpPlayground.noToolSelected': '初始化会话并选择工具以配置参数。',

	'mcpPlayground.arguments.label': '参数 JSON',
	'mcpPlayground.callTool': '调用工具',

	'mcpPlayground.initializeFailed': 'MCP 初始化失败',
	'mcpPlayground.callFailed': 'MCP tools/call 调用失败',
	'mcpPlayground.parseArgumentsError': '参数必须是 JSON 对象。',
	'mcpPlayground.toolArguments.noArguments': '该工具未声明参数。',

	// ---- McpPlayground page: result panel ----
	'mcpPlayground.result.title': '结果',
	'mcpPlayground.result.emptyTitle': '暂无响应',
	'mcpPlayground.result.emptyDescription': '初始化或发送工具请求以查看 MCP 行为。',
	'mcpPlayground.result.tagError': '错误',
	'mcpPlayground.result.tagToolError': '工具错误',
	'mcpPlayground.result.errorCard': '错误',
	'mcpPlayground.result.toolsDiscovered': '发现 {count} 个工具',
	'mcpPlayground.result.toolError': '工具错误',
	'mcpPlayground.result.toolOutput': '工具输出',
	'mcpPlayground.result.structuredContent': '结构化内容',
	'mcpPlayground.result.response': '响应',
	'mcpPlayground.result.rawJson': '原始 JSON',

	'mcpPlayground.contentBlock.resource': '资源',
	'mcpPlayground.contentBlock.imageAlt': 'MCP 工具输出'
};
