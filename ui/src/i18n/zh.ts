/**
 * Chinese (zh) UI dictionary — the default language.
 *
 * Keys are semantic (`area.component.name`); the English text lives inline in
 * the components as the `t(key, fallback)` second argument, so pages can be
 * migrated incrementally: any key missing here simply falls back to English.
 *
 * `{name}` placeholders are interpolated via `t(key, fallback, vars)`.
 *
 * Per-area dictionaries live in `src/i18n/dict/` and are merged below; keep
 * keys globally unique across all files (verified by the integration check).
 */
import { fleetZh } from '@/i18n/dict/fleet';
import { guardrailsZh } from '@/i18n/dict/guardrails';
import { keysZh } from '@/i18n/dict/keys';
import { logsZh } from '@/i18n/dict/logs';
import { modelsZh } from '@/i18n/dict/models';
import { playgroundZh } from '@/i18n/dict/playground';
import { trafficNetZh } from '@/i18n/dict/trafficNet';
import { trafficRoutesZh } from '@/i18n/dict/trafficRoutes';

const base: Record<string, string> = {
	// Language switcher
	'lang.switch': '切换语言',

	// Shell: sidebar links
	'shell.links.documentation': '文档',
	'shell.links.feedback': '反馈',

	// Shell: topbar
	'shell.theme.toggle': '切换主题',

	// Shell: status banners
	'shell.banner.reloadFailed.title': '配置重载失败',
	'shell.banner.reloadFailed.body':
		'上次配置重载被拒绝，网关仍在运行之前的配置。请修正配置并保存后重试。',
	'shell.banner.readOnly.title': '只读模式',
	'shell.banner.readOnly.body': '界面已配置为只读，编辑功能已禁用。',

	// Shell: user menu
	'shell.user.signedIn': '已登录',
	'shell.user.account': '账号：{name}',
	'shell.user.yourAccount': '你的账号',
	'shell.user.signedInAs': '当前登录身份',
	'shell.user.signOut': '退出登录',

	// Shell: navigation groups
	'nav.group.gateway': '网关',
	'nav.group.llm': 'LLM',
	'nav.group.mcp': 'MCP',
	'nav.group.traffic': '流量',
	'nav.group.tools': '工具',
	'nav.group.fleet': 'Agent 舰队',

	// Shell: navigation items
	'nav.home': '首页',
	'nav.getStarted': '快速开始',
	'nav.llm.models': '模型',
	'nav.llm.providers': '提供商',
	'nav.llm.policies': '策略',
	'nav.llm.guardrails': '护栏',
	'nav.llm.keys': '虚拟 API 密钥',
	'nav.llm.costs': '成本',
	'nav.llm.analytics': '分析',
	'nav.llm.logs': '日志',
	'nav.llm.clientSetup': '客户端接入',
	'nav.llm.playground': '对话演练场',
	'nav.mcp.servers': '服务器',
	'nav.mcp.policies': '策略',
	'nav.mcp.playground': '工具演练场',
	'nav.traffic.gateways': '网关实例',
	'nav.traffic.listeners': '监听器',
	'nav.traffic.routes': '路由',
	'nav.traffic.policies': '策略',
	'nav.tools.cel': 'CEL 演练场',
	'nav.tools.rawConfig': '原始配置',
	'nav.tools.settings': '设置',
	'nav.fleet.playground': 'A2A 演练场',
	'nav.fleet.agents': 'Agent 管理',

	// Get started page
	'getStarted.llm.title': '启用 LLM',
	'getStarted.llm.description': '向配置添加 LLM 设置，然后配置模型。',
	'getStarted.mcp.title': '启用 MCP',
	'getStarted.mcp.description': '向配置添加 MCP 设置，然后连接服务器。',
	'getStarted.traffic.title': '启用流量',
	'getStarted.traffic.description': '向配置添加流量设置，然后配置网关和路由。',
	'getStarted.continueToModels': '前往模型配置',
	'getStarted.continueToServers': '前往服务器配置',
	'getStarted.continueToGateways': '前往网关配置',
	'getStarted.opening': '正在打开{destination}',
	'getStarted.loadingConfig': '正在加载网关配置',
	'getStarted.configApiUnavailable': '配置 API 不可用',
	'getStarted.saveFailed': '保存失败',
	'getStarted.advanced': '高级选项',
	'getStarted.gateway': '网关',
	'getStarted.automatic': '自动（{gateways}）',
	'getStarted.useConfiguredGateway': '使用已配置的网关。',
	'getStarted.createDefaultGateway': '创建默认网关。',
	'getStarted.enable': '启用',
	'getStarted.backToHome': '返回首页',

	// Login page
	'login.title': '登录',
	'login.heading': '登录',
	'login.description': '使用组织身份提供商（IdP）登录以继续。',
	'login.sso': '使用 SSO 登录',

	// Home page
	'home.gatewayOverview': '网关概览',
	'home.welcome': '欢迎使用 Agentgateway',
	'home.skipSetup': '跳过设置',
	'home.startupIntro': '选择此网关要承载的内容。跳过的内容之后可以随时启用。',
	'home.startupLlmDescription': '模型、提供商和 API 密钥。',
	'home.startupMcpDescription': 'MCP 服务器和工具。',
	'home.startupTrafficDescription': 'HTTP 和 TCP 路由及后端。',
	'home.chip.enabled': '{label} 已启用',
	'home.chip.enable': '启用 {label}',
	'home.enableSurface': '启用{surface}',
	'home.warnings.count': '{count} 条警告',
	'home.docs': '文档',
	'home.uiNoAuth.title': '界面未启用认证即对外暴露',
	'home.uiNoAuth.configure': '配置界面策略',
	'home.uiNoAuth.body': '未认证用户即可访问界面；建议添加认证或授权策略来保护界面。',
	'home.llm.setupText': '添加模型后才能承载 LLM 流量。',
	'home.setupModels': '配置模型',
	'home.mcp.setupText': '添加 MCP 目标后才能使用工具。',
	'home.setupServers': '配置服务器',
	'home.traffic.setupListener': '添加监听器后才能承载 HTTP 或 TCP 流量。',
	'home.traffic.setupGateway': '添加网关后才能承载 HTTP 流量。',
	'home.setupListeners': '配置监听器',
	'home.setupGateways': '配置网关',
	'home.count.binds': '{count} 个监听端口',
	'home.count.listeners': '{count} 个监听器',
	'home.count.routes': '{count} 条路由',
	'home.count.gateways': '{count} 个网关',
	'home.count.models': '{count} 个模型',
	'home.count.virtualModels': '{count} 个虚拟模型',
	'home.count.providers': '{count} 个共享提供商',
	'home.count.servers': '{count} 个已配置服务器',
	'home.overview.gateway': '网关 {names}',
	'home.overview.port': '端口 {port}',

	// Raw config page
	'rawConfig.loading': '正在加载原始配置……',

	// Common
	'common.continue': '继续',
	'common.settings': '设置'
};

export const zh: Record<string, string> = {
	...base,
	...modelsZh,
	...trafficRoutesZh,
	...guardrailsZh,
	...keysZh,
	...trafficNetZh,
	...logsZh,
	...playgroundZh,
	...fleetZh
};
