/** Chinese translations for TrafficRoutes and DumpPolicies pages. */
export const trafficRoutesZh: Record<string, string> = {
	// Traffic routes: shared strings used by both editor pages and the drawers
	'trafficRoutes.shared.title': '流量路由',
	'trafficRoutes.shared.description': '匹配传入的 HTTP 与 TCP 流量，并挂载内联后端。',
	'trafficRoutes.shared.addRoute': '添加路由',
	'trafficRoutes.shared.editRoute': '编辑路由',
	'trafficRoutes.shared.deleteRoute': '删除路由',
	'trafficRoutes.shared.saveRoute': '保存路由',
	'trafficRoutes.shared.routeConfigDiff': '路由配置差异',
	'trafficRoutes.shared.saveFailed': '保存失败',
	'trafficRoutes.shared.configurationSaved': '配置已保存',
	'trafficRoutes.shared.loading': '正在加载流量路由',
	'trafficRoutes.shared.configApiUnavailable': '配置 API 不可用',
	'trafficRoutes.shared.manageGateways': '管理网关',
	'trafficRoutes.shared.empty.title': '暂无流量路由',
	'trafficRoutes.shared.noBackends': '无后端',
	'trafficRoutes.shared.routePolicies': '路由策略',
	'trafficRoutes.shared.backendPolicies': '后端策略',
	'trafficRoutes.shared.regex': '正则',
	'trafficRoutes.shared.regexValue': '正则值',
	'trafficRoutes.shared.exactValue': '精确值',

	// Traffic routes: shared table columns
	'trafficRoutes.shared.column.name': '名称',
	'trafficRoutes.shared.column.type': '类型',
	'trafficRoutes.shared.column.match': '匹配',
	'trafficRoutes.shared.column.backends': '后端',

	// Traffic routes: shared form field labels
	'trafficRoutes.shared.field.name': '名称',
	'trafficRoutes.shared.field.hostnames': '主机名',
	'trafficRoutes.shared.field.gateway': '网关',
	'trafficRoutes.shared.field.listener': '监听器',
	'trafficRoutes.shared.field.path': '路径',
	'trafficRoutes.shared.field.method': '方法',
	'trafficRoutes.shared.field.weight': '权重',
	'trafficRoutes.shared.field.host': '主机',
	'trafficRoutes.shared.field.hostname': '主机名',
	'trafficRoutes.shared.field.port': '端口',
	'trafficRoutes.shared.field.namespace': '命名空间',
	'trafficRoutes.shared.field.backendReference': '后端引用',
	'trafficRoutes.shared.field.routeGroup': '路由组',

	// Traffic routes: page entry
	'trafficRoutes.page.detectingMode': '正在检测流量配置模式',
	'trafficRoutes.page.readOnlyDescription': '来自当前网关配置导出的只读路由清单。',

	// Traffic routes: listener-based editor page
	'trafficRoutes.editorPage.column.bind': '监听端口',
	'trafficRoutes.editorPage.column.listener': '监听器',
	'trafficRoutes.editorPage.empty.legacyDescription': '在 HTTP 或 TCP 监听器下添加路由。',
	'trafficRoutes.editorPage.empty.gatewayDescription': '新的 HTTP 路由配置请使用流量网关。',
	'trafficRoutes.editorPage.mixedListeners.title': '部分监听器混用了 HTTP 与 TCP 路由',
	'trafficRoutes.editorPage.mixedListeners.body': '请先拆分混合监听器，再使用路由表单。',
	'trafficRoutes.routeEditor.listener.tooltip': '拥有该路由的监听器。',

	// Traffic routes: gateway-based editor page
	'trafficRoutes.gatewayRoutesPage.description': '将 HTTP 与 TCP 路由挂载到流量网关。',
	'trafficRoutes.gatewayRoutesPage.column.kind': '种类',
	'trafficRoutes.gatewayRoutesPage.column.gateway': '网关',
	'trafficRoutes.gatewayRoutesPage.unassigned': '未分配',
	'trafficRoutes.gatewayRoutesPage.routesHidden.title': '路由已隐藏',
	'trafficRoutes.gatewayRoutesPage.routesHidden.body': '你当前的访问权限不包含查看流量网关和路由。',
	'trafficRoutes.gatewayRoutesPage.emptyNoGateways.title': '暂无流量网关',
	'trafficRoutes.gatewayRoutesPage.emptyNoGateways.description': '请先添加网关，再挂载路由。',
	'trafficRoutes.gatewayRoutesPage.emptyRoutes.description': '将路由挂载到网关。',
	'trafficRoutes.gatewayRoutesPage.unnamedEditHint': '未命名路由需在原始配置中编辑',
	'trafficRoutes.gatewayRoutesPage.unnamedDeleteHint': '未命名路由需在原始配置中删除',
	'trafficRoutes.gatewayRoutesPage.fileOwnedDeleteHint': '由文件管理的路由无法在此删除',

	// Traffic routes: delete confirmation
	'trafficRoutes.deleteDialog.title': '删除路由？',
	'trafficRoutes.deleteDialog.lead': '删除',
	'trafficRoutes.deleteDialog.tail': '？匹配到此路由的流量将无法再到达其后端。',

	// Traffic routes: gateway route drawer
	'trafficRoutes.gatewayRouteEditor.kind.label': '种类',
	'trafficRoutes.gatewayRouteEditor.kind.tooltip': '路由协议类型。',
	'trafficRoutes.gatewayRouteEditor.kind.aria': '路由种类',
	'trafficRoutes.gatewayRouteEditor.gateway.tooltip': '拥有该路由的网关或网关监听器。',

	// Traffic routes: gateway picker options
	'trafficRoutes.gatewayOption.allListeners': '{name}（全部 {kind} 监听器）',
	'trafficRoutes.gatewayOption.port': '端口 {port}',

	// Traffic routes: HTTP match editor
	'trafficRoutes.httpMatchEditor.pathMatch.label': '路径匹配',
	'trafficRoutes.pathKind.pathPrefix': '前缀',
	'trafficRoutes.pathKind.exact': '精确',
	'trafficRoutes.pathKind.regex': '正则',

	// Traffic routes: header match conditions
	'trafficRoutes.headerConditionsEditor.title': '请求头',
	'trafficRoutes.headerConditionsEditor.hint': '列出的每个请求头条件都必须匹配。',
	'trafficRoutes.headerConditionsEditor.addHeader': '添加请求头',
	'trafficRoutes.headerConditionsEditor.empty': '暂无请求头条件。',
	'trafficRoutes.headerConditionRow.name': '请求头名称',
	'trafficRoutes.headerConditionRow.value': '请求头值',
	'trafficRoutes.headerConditionRow.remove': '移除请求头条件',

	// Traffic routes: query match conditions
	'trafficRoutes.queryConditionsEditor.title': '查询参数',
	'trafficRoutes.queryConditionsEditor.hint': '列出的每个查询参数条件都必须匹配。',
	'trafficRoutes.queryConditionsEditor.addQuery': '添加查询参数',
	'trafficRoutes.queryConditionsEditor.empty': '暂无查询参数条件。',
	'trafficRoutes.queryConditionRow.name': '查询参数名称',
	'trafficRoutes.queryConditionRow.value': '查询参数值',
	'trafficRoutes.queryConditionRow.remove': '移除查询参数条件',

	// Traffic routes: backend editors
	'trafficRoutes.backendsEditor.title': '后端',
	'trafficRoutes.backendsEditor.hint': '匹配到此路由的流量会转发到这些目标。',
	'trafficRoutes.backendsEditor.addBackend': '添加后端',
	'trafficRoutes.backendsEditor.empty': '暂无后端配置。',
	'trafficRoutes.routeBackendRow.targetType': '目标类型',
	'trafficRoutes.routeBackendRow.targetTypeAria': '后端目标类型',
	'trafficRoutes.routeBackendRow.remove': '移除后端',
	'trafficRoutes.backendKind.host': '主机',
	'trafficRoutes.backendKind.service': '服务',
	'trafficRoutes.backendKind.dynamic': '动态',
	'trafficRoutes.backendTargetFields.dynamicHint': '该后端已启用动态后端选择。',

	// Dump policies: page
	'dumpPolicies.page.title': '策略',
	'dumpPolicies.page.description': '来自当前网关配置导出的只读顶层策略。',
	'dumpPolicies.page.loading': '正在加载运行时策略',
	'dumpPolicies.page.dumpUnavailable': '配置导出不可用',
	'dumpPolicies.page.unavailable.title': '只读策略不可用',
	'dumpPolicies.page.unavailable.body': '只有在网关以 XDS 配置运行时，才能读取顶层运行时策略。',
	'dumpPolicies.page.empty.title': '暂无顶层策略',
	'dumpPolicies.page.empty.description': '当前网关配置导出中没有顶层策略。',

	// Dump policies: table
	'dumpPolicies.table.column.name': '名称',
	'dumpPolicies.table.column.target': '目标',
	'dumpPolicies.table.column.type': '类型',
	'dumpPolicies.table.column.inheritance': '继承',
	'dumpPolicies.table.column.actions': '操作',
	'dumpPolicies.table.policyKind': '策略',
	'dumpPolicies.table.viewPolicy': '查看策略',
	'dumpPolicies.table.viewPolicyName': '查看 {name}',
	'dumpPolicies.inheritance.default': '默认',
	'dumpPolicies.policyKind.fallback': '策略',

	// Dump policies: drawer
	'dumpPolicies.drawer.target': '目标',
	'dumpPolicies.drawer.type': '类型',
	'dumpPolicies.drawer.policyYaml': '策略 YAML',

	// Dump policies: target labels
	'dumpPolicies.target.unknown': '未知目标',
	'dumpPolicies.target.fallback': '目标',
	'dumpPolicies.target.gatewayKind': '网关',
	'dumpPolicies.target.gateway': '网关 {namespace}/{name}{listener}',
	'dumpPolicies.target.routeKind': '路由',
	'dumpPolicies.target.route': '{kind} {namespace}/{name}{rule}',
	'dumpPolicies.target.backendKind': '后端',
	'dumpPolicies.target.backendName': '后端 {name}',
	'dumpPolicies.target.backend': '后端 {namespace}/{name}{section}',
	'dumpPolicies.target.service': '服务 {namespace}/{hostname}{port}',
	'dumpPolicies.target.listenerSetKind': '监听器集',
	'dumpPolicies.target.listenerSet': '监听器集 {namespace}/{name}{section}'
};
