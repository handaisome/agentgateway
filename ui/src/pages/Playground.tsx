import { useMutation } from '@tanstack/react-query';
import { Button, Checkbox, Input, Tag } from 'antd';
import {
	Bot,
	Braces,
	ChevronDown,
	Clock3,
	GitBranch,
	Hash,
	KeyRound,
	Loader2,
	Send,
	TextCursorInput,
	User
} from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useState } from 'react';

import { sendChatCompletion, sendMcpJsonRpc } from '@/api/playgroundApi';
import { claudeSubscriptionWarning } from '@/claudeSubscription';
import {
	ButtonLink,
	Dropdown,
	Field,
	FieldGroup,
	JsonBlock,
	PageHeader,
	Panel,
	StatusBanner
} from '@/components/Primitives';
import { ProviderIcon } from '@/components/ProviderIcon';
import { WildcardModelSelector } from '@/components/WildcardModelSelector';
import { providerLabel } from '@/config';
import { contentKeys } from '@/contentKeys';
import { corsNeedsUpdate, currentOrigin, playgroundCorsPolicy, waitForLlmCors } from '@/cors';
import { hasKeyValue, keyLabel } from '@/credentialDisplay';
import { llmPlaygroundEndpoint, mcpPlaygroundEndpoint } from '@/gatewayUrls';
import {
	useConfigResourcesByKind,
	useLlmClientData,
	useMcpEndpoints,
	useRuntimeInfo,
	useStoredStringState,
	useUpsertPolicyResource
} from '@/hooks';
import type { I18nValue } from '@/i18n';
import { useI18n } from '@/i18n';
import { extractMcpTools, initializeMcpSession, type McpTool, nextRpcId } from '@/mcp';
import { modelLabel, modelMatchHeaders, modelOptionValue, modelSubtitle } from '@/modelLabel';
import {
	catalogProviderName,
	isWildcardModelName,
	modelProviderLabel,
	resolveModelName,
	wildcardMatchesModel
} from '@/modelResolution';
import type { CorsPolicy, LlmModel, LlmProvider, ProviderName } from '@/types';

type ChatMessage = {
	role: 'system' | 'user' | 'assistant' | 'tool';
	content: string;
	tool_call_id?: string;
	name?: string;
	tool_calls?: ToolCall[];
	arguments?: unknown;
	meta?: MessageMeta;
	raw?: unknown;
};

type MessageMeta = {
	status?: string;
	model?: string;
	provider?: string;
	latencyMs?: number;
	inputTokens?: number;
	outputTokens?: number;
	totalTokens?: number;
	cost?: number;
};

type PlaygroundTool = McpTool & {
	functionName: string;
};

type ToolCall = {
	id: string;
	type?: string;
	function?: {
		name?: string;
		arguments?: string;
	};
};

type ToolExecution = {
	call: ToolCall;
	tool?: PlaygroundTool;
	arguments: unknown;
	result: unknown;
};

type RunStep = {
	label: string;
	state: 'pending' | 'active' | 'done' | 'error';
};

type Translate = I18nValue['t'];

type RequestModelOption = { kind: 'model'; config: LlmModel } | { kind: 'virtual' };

const storageKeys = {
	model: 'playgroundModel',
	specificModel: 'playgroundSpecificModel',
	apiKeyMode: 'playgroundApiKeyMode',
	selectedKey: 'playgroundSelectedKeyRef'
};

const legacySecretStorageKeys = [
	'playgroundSelectedKey',
	'playgroundSystemMessage',
	'playgroundPrompt',
	'playgroundMcpEnabled'
];

export function PlaygroundPage() {
	const { t } = useI18n();
	const {
		models,
		virtualModels,
		providers,
		apiKeys,
		modelsHidden,
		isLoading: configDataLoading,
		error: configDataError
	} = useLlmClientData();
	const runtime = useRuntimeInfo();
	const hybrid = runtime.data?.ui.configStoreMode === 'hybrid';
	const llmPolicyQuery = useConfigResourcesByKind('llm.policy');
	const mcp = useMcpEndpoints();
	const upsertPolicy = useUpsertPolicyResource();
	const modelOptions = useMemo(
		() => [
			...models.map((item, index) => ({
				kind: 'model' as const,
				name: item.name,
				value: modelOptionValue(models, index),
				description: modelSubtitle(item) || undefined,
				icon: <ProviderIcon provider={modelProviderLabel(item, providers) as ProviderName} />,
				searchText: `${item.name} ${modelProviderLabel(item, providers)} ${providerLabel(item.provider)}`,
				config: item
			})),
			...virtualModels.map(item => ({
				kind: 'virtual' as const,
				name: item.name,
				value: item.name,
				description: t('playground.option.virtualModel', 'Virtual model'),
				icon: <GitBranch size={16} />,
				searchText: `${item.name} virtual`,
				config: item
			}))
		],
		[models, providers, virtualModels, t]
	);
	const rawVirtualKeys = useMemo(() => apiKeys.filter(hasKeyValue), [apiKeys]);
	const [storedModel, setStoredModel] = useStoredStringState(storageKeys.model, '');
	const [model, setModel] = useState(() => queryModel() ?? storedModel);
	const endpoints = runtime.data?.config?.endpoints;
	const llmEndpoint = llmPlaygroundEndpoint(endpoints?.llm);
	const llmBaseUrl = llmEndpoint.baseUrl;
	const [specificModel, setSpecificModel] = useStoredStringState(storageKeys.specificModel, '');
	const [apiKeyMode, setApiKeyMode] = useState<'saved' | 'raw'>(() => storedApiKeyMode());
	const [selectedKeyRef, setSelectedKeyRef] = useStoredStringState(storageKeys.selectedKey, '');
	const [apiKey, setApiKey] = useState('');
	const [system, setSystem] = useState('You are a concise assistant.');
	const [systemOpen, setSystemOpen] = useState(false);
	const [prompt, setPrompt] = useState('');
	const [messages, setMessages] = useState<ChatMessage[]>([]);
	const [error, setError] = useState<string | null>(null);
	const [loading, setLoading] = useState(false);
	const [runSteps, setRunSteps] = useState<RunStep[]>([]);
	// Tools come from the first MCP endpoint: the top-level targets when there are any.
	const firstMcpEndpoint = mcp.endpoints[0];
	const mcpEndpoint = mcpPlaygroundEndpoint(endpoints?.mcp, firstMcpEndpoint?.path);
	const derivedMcpBaseUrl = mcpEndpoint.baseUrl;
	const [mcpEnabled, setMcpEnabled] = useState(false);
	const [mcpSessionId, setMcpSessionId] = useState('');
	const [mcpTools, setMcpTools] = useState<PlaygroundTool[]>([]);
	const mcpServerCount = firstMcpEndpoint?.targets.length ?? 0;

	useEffect(() => {
		for (const key of legacySecretStorageKeys) localStorage.removeItem(key);
	}, []);

	const savedModelExists = modelOptions.some(item => item.value === model);
	const selectedModel = (savedModelExists ? model : '') || modelOptions[0]?.value || '';
	const selectedModelOption = modelOptions.find(item => item.value === selectedModel);
	const selectedModelConfig =
		selectedModelOption?.kind === 'model' ? selectedModelOption.config : undefined;
	const displayRequestModel = playgroundRequestModel(
		selectedModelOption,
		selectedModel,
		specificModel,
		providers
	);
	const selectedCatalogProvider = selectedModelConfig
		? catalogProviderName(selectedModelConfig.provider, providers)
		: null;
	const selectedKeyOptionRef = rawVirtualKeys.some(
		(item, index) => virtualKeyStorageRef(item, index) === selectedKeyRef
	)
		? selectedKeyRef
		: rawVirtualKeys[0]
			? virtualKeyStorageRef(rawVirtualKeys[0], 0)
			: '';
	const savedKey =
		rawVirtualKeys.find((item, index) => virtualKeyStorageRef(item, index) === selectedKeyOptionRef)
			?.key ??
		rawVirtualKeys[0]?.key ??
		'';
	const selectedKeyValue = apiKeyMode === 'saved' && rawVirtualKeys.length > 0 ? savedKey : apiKey;
	const llmCorsResource = llmPolicyQuery.data?.resources.find(policy => policy.id === 'cors');
	const llmCors = llmCorsResource?.value as CorsPolicy | undefined;
	const applyCors = useMutation({
		mutationFn: async () => {
			await upsertPolicy.mutateAsync({
				kind: 'llm.policy',
				id: 'cors',
				value: playgroundCorsPolicy(llmCors, 'llm')
			});
			await waitForLlmCors(llmBaseUrl);
		}
	});
	const fileCorsOwned = llmCorsResource?.source === 'file';
	const mcpCors = mcp.corsFor(firstMcpEndpoint);
	const needsCors =
		applyCors.isPending ||
		applyCors.isError ||
		(llmPolicyQuery.data && !llmEndpoint.sameOrigin ? corsNeedsUpdate(llmCors, 'llm') : false);
	const needsMcpCors =
		mcpEnabled && mcpCors && !mcpEndpoint.sameOrigin
			? corsNeedsUpdate(mcpCors.policy, 'mcp')
			: false;
	const sendBlockers = sendReadinessBlockers(
		{
			loading,
			displayRequestModel,
			prompt,
			modelOptionsCount: modelOptions.length,
			selectedKeyValue,
			apiKeyMode,
			virtualKeysCount: rawVirtualKeys.length
		},
		t
	);
	if (applyCors.isPending || applyCors.isError)
		sendBlockers.push(t('playground.blockers.waitingForCors', 'Waiting for the LLM CORS policy.'));
	const corsSaving = upsertPolicy.isPending || applyCors.isPending;
	const corsSaveError = applyCors.error?.message ?? upsertPolicy.error?.message ?? null;

	function applyLlmCors() {
		applyCors.mutate();
	}

	function applyMcpCors() {
		if (!mcpCors) return;
		upsertPolicy.mutate({
			kind: 'mcp.policy',
			id: mcpCors.id,
			value: playgroundCorsPolicy(mcpCors.policy, 'mcp')
		});
	}

	useEffect(() => {
		if (modelOptions.length > 0 && model && !savedModelExists) setModel('');
	}, [model, modelOptions, savedModelExists]);

	useEffect(() => {
		setStoredModel(model);
	}, [model, setStoredModel]);

	useEffect(() => {
		if (
			rawVirtualKeys[0]?.key &&
			!rawVirtualKeys.some((item, index) => virtualKeyStorageRef(item, index) === selectedKeyRef)
		) {
			setSelectedKeyRef(virtualKeyStorageRef(rawVirtualKeys[0], 0));
		}
	}, [selectedKeyRef, setSelectedKeyRef, rawVirtualKeys]);

	useEffect(() => {
		localStorage.setItem(storageKeys.apiKeyMode, apiKeyMode);
	}, [apiKeyMode]);

	useEffect(() => {
		if (mcpServerCount === 0 && mcpEnabled) setMcpEnabled(false);
	}, [mcpEnabled, mcpServerCount]);

	async function loadMcpTools(bearerToken: string) {
		let sessionId = await initializeMcpSession(
			derivedMcpBaseUrl,
			'agentgateway-ui-llm-playground',
			mcpSessionId,
			bearerToken
		);
		setMcpSessionId(sessionId);
		const response = await sendMcpJsonRpc({
			baseUrl: derivedMcpBaseUrl,
			sessionId,
			bearerToken,
			body: {
				jsonrpc: '2.0',
				id: nextRpcId(),
				method: 'tools/list',
				params: {}
			}
		});
		if (response.sessionId) {
			sessionId = response.sessionId;
			setMcpSessionId(response.sessionId);
		}
		const tools = extractMcpTools(response.body).map(tool => ({
			...tool,
			functionName: toFunctionName(tool.name)
		}));
		setMcpTools(tools);
		return { tools, sessionId };
	}

	async function send() {
		const userMessage = prompt.trim();
		if (!userMessage) return;
		const stepPreparing = t('playground.step.preparing', 'Preparing request');
		const stepInitMcp = t('playground.step.initMcpTools', 'Initializing MCP tools');
		const stepSending = t('playground.step.sendingCompletion', 'Sending chat completion');
		const stepWaiting = t('playground.step.waitingResponse', 'Waiting for model response');
		const stepToolResults = t('playground.step.sendingToolResults', 'Sending tool results');
		const stepWaitingFinal = t('playground.step.waitingFinal', 'Waiting for final response');
		const stepCallingTools = (count: number) =>
			t('playground.step.callingTools', `Calling ${count} MCP ${count === 1 ? 'tool' : 'tools'}`, {
				count
			});
		const userChatMessage: ChatMessage = { role: 'user', content: userMessage };
		const outboundMessages: ChatMessage[] = [
			...(system.trim() ? [{ role: 'system' as const, content: system.trim() }] : []),
			...messages,
			userChatMessage
		];
		setLoading(true);
		setError(null);
		setRunSteps([
			{ label: stepPreparing, state: 'active' },
			{ label: stepSending, state: 'pending' },
			{ label: stepWaiting, state: 'pending' }
		]);
		try {
			const requestModel = playgroundRequestModel(
				selectedModelOption,
				selectedModel,
				specificModel,
				providers
			);
			let availableMcpTools = mcpTools;
			let activeMcpSessionId = mcpSessionId;
			if (mcpEnabled && mcpTools.length === 0) {
				setRunSteps([
					{ label: stepPreparing, state: 'done' },
					{ label: stepInitMcp, state: 'active' },
					{ label: stepSending, state: 'pending' },
					{ label: stepWaiting, state: 'pending' }
				]);
				const loaded = await loadMcpTools(selectedKeyValue);
				availableMcpTools = loaded.tools;
				activeMcpSessionId = loaded.sessionId;
				if (availableMcpTools.length === 0) {
					throw new Error(
						t('playground.error.noMcpTools', 'No MCP tools are available from the MCP gateway.')
					);
				}
			}
			const tools =
				mcpEnabled && availableMcpTools.length > 0
					? availableMcpTools.map(toolToOpenAiFunction)
					: undefined;
			setRunSteps([
				{ label: stepPreparing, state: 'done' },
				...(mcpEnabled ? [{ label: stepInitMcp, state: 'done' as const }] : []),
				{ label: stepSending, state: 'active' },
				{ label: stepWaiting, state: 'pending' }
			]);
			const started = performance.now();
			const response = await sendChatCompletion({
				baseUrl: llmBaseUrl,
				model: requestModel,
				apiKey: selectedKeyValue,
				messages: toOpenAiMessages(outboundMessages),
				tools,
				headers: selectedModelConfig && modelMatchHeaders(selectedModelConfig)
			});
			const firstLatencyMs = Math.round(performance.now() - started);
			setRunSteps([
				{ label: stepPreparing, state: 'done' },
				...(mcpEnabled ? [{ label: stepInitMcp, state: 'done' as const }] : []),
				{ label: stepSending, state: 'done' },
				{ label: stepWaiting, state: 'done' }
			]);
			const toolCalls = extractToolCalls(response);
			if (mcpEnabled && toolCalls.length > 0) {
				const assistantMessage: ChatMessage = {
					role: 'assistant',
					content: assistantContent(response),
					tool_calls: toolCalls,
					meta: responseMeta(
						response,
						requestModel,
						selectedCatalogProvider ?? undefined,
						firstLatencyMs
					),
					raw: response
				};
				setMessages(current => [...current, userChatMessage, assistantMessage]);
				setPrompt('');
				setRunSteps([
					{ label: stepPreparing, state: 'done' },
					{ label: stepInitMcp, state: 'done' },
					{ label: stepSending, state: 'done' },
					{
						label: stepCallingTools(toolCalls.length),
						state: 'active'
					},
					{ label: stepToolResults, state: 'pending' },
					{ label: stepWaitingFinal, state: 'pending' }
				]);
				const executions = await executeToolCalls(
					toolCalls,
					availableMcpTools,
					derivedMcpBaseUrl,
					activeMcpSessionId,
					selectedKeyValue,
					setMcpSessionId
				);
				const toolMessages: ChatMessage[] = executions.map(execution => ({
					role: 'tool',
					tool_call_id: execution.call.id,
					name: execution.tool?.functionName ?? execution.call.function?.name,
					content: toolResultText(execution.result),
					arguments: execution.arguments,
					raw: execution.result
				}));
				setMessages(current => [...current, ...toolMessages]);
				const followUpMessages = [...outboundMessages, assistantMessage, ...toolMessages];
				setRunSteps([
					{ label: stepPreparing, state: 'done' },
					{ label: stepInitMcp, state: 'done' },
					{ label: stepSending, state: 'done' },
					{
						label: stepCallingTools(toolCalls.length),
						state: 'done'
					},
					{ label: stepToolResults, state: 'active' },
					{ label: stepWaitingFinal, state: 'pending' }
				]);
				const finalStarted = performance.now();
				const finalResponse = await sendChatCompletion({
					baseUrl: llmBaseUrl,
					model: requestModel,
					apiKey: selectedKeyValue,
					messages: toOpenAiMessages(followUpMessages),
					tools,
					headers: selectedModelConfig && modelMatchHeaders(selectedModelConfig)
				});
				const finalLatencyMs = Math.round(performance.now() - finalStarted);
				setRunSteps([
					{ label: stepPreparing, state: 'done' },
					{ label: stepInitMcp, state: 'done' },
					{ label: stepSending, state: 'done' },
					{
						label: stepCallingTools(toolCalls.length),
						state: 'done'
					},
					{ label: stepToolResults, state: 'done' },
					{ label: stepWaitingFinal, state: 'done' }
				]);
				setMessages(current => [
					...current,
					{
						role: 'assistant',
						content: assistantText(finalResponse),
						meta: responseMeta(
							finalResponse,
							requestModel,
							selectedCatalogProvider ?? undefined,
							finalLatencyMs
						),
						raw: finalResponse
					}
				]);
			} else {
				setMessages(current => [
					...current,
					userChatMessage,
					{
						role: 'assistant',
						content: assistantText(response),
						meta: responseMeta(
							response,
							requestModel,
							selectedCatalogProvider ?? undefined,
							firstLatencyMs
						),
						raw: response
					}
				]);
				setPrompt('');
			}
		} catch (err) {
			setRunSteps(current =>
				current.map(step => (step.state === 'active' ? { ...step, state: 'error' } : step))
			);
			setError(
				err instanceof Error ? err.message : t('playground.error.requestFailed', 'Request failed')
			);
		} finally {
			setLoading(false);
		}
	}

	const messageKeys = contentKeys(messages.map(message => message.role));
	return (
		<div className="page-stack">
			<PageHeader
				title={t('playground.title', 'LLM Playground')}
				description={t('playground.description', 'Send test requests through the gateway.')}
			/>
			{configDataLoading ? (
				<StatusBanner
					state="loading"
					title={t('playground.loadingConfig', 'Loading LLM configuration')}
				/>
			) : configDataError ? (
				<StatusBanner
					state="bad"
					title={t('playground.configApiUnavailable', 'Configuration API unavailable')}
				>
					{configDataError.message}
				</StatusBanner>
			) : null}
			{needsCors ? (
				<StatusBanner
					state="warn"
					title={t('playground.browserAccessBlockedTitle', 'Browser access is not allowed')}
					action={
						hybrid && fileCorsOwned ? (
							<ButtonLink to="/llm/policies" hash="cors">
								{t('playground.configureCors', 'Configure CORS')}
							</ButtonLink>
						) : (
							<Button disabled={corsSaving} onClick={applyLlmCors}>
								{t('playground.applyCors', 'Apply CORS')}
							</Button>
						)
					}
				>
					{t(
						'playground.corsNeededBody',
						'Add {origin} to the LLM CORS policy so this playground can call the gateway from the browser.',
						{ origin: currentOrigin() }
					)}
				</StatusBanner>
			) : null}
			{needsMcpCors ? (
				<StatusBanner
					state="warn"
					title={t('playground.mcpBrowserAccessBlockedTitle', 'MCP browser access is not allowed')}
					action={
						hybrid && mcpCors?.fileOwned ? (
							<ButtonLink to="/mcp/policies" hash="cors">
								{t('playground.configureCors', 'Configure CORS')}
							</ButtonLink>
						) : (
							<Button disabled={corsSaving} onClick={applyMcpCors}>
								{t('playground.applyMcpCors', 'Apply MCP CORS')}
							</Button>
						)
					}
				>
					{t(
						'playground.mcpCorsNeededBody',
						'Add {origin} to the MCP CORS policy so the playground can list and call MCP tools from the browser.',
						{ origin: currentOrigin() }
					)}
				</StatusBanner>
			) : null}
			{!configDataLoading && !configDataError && modelOptions.length === 0 ? (
				modelsHidden ? (
					<StatusBanner state="info" title={t('playground.modelsHiddenTitle', 'Models are hidden')}>
						{t('playground.modelsHiddenBody', 'Your access does not include viewing models.')}
					</StatusBanner>
				) : (
					<StatusBanner
						state="warn"
						title={t('playground.noConfiguredModelsTitle', 'No configured models')}
					>
						{t('playground.noConfiguredModelsBody', 'Create a model before testing chat traffic.')}
					</StatusBanner>
				)
			) : null}
			{claudeSubscriptionWarning(selectedModelConfig, providers) ? (
				<StatusBanner
					state="warn"
					title={t('playground.claudeSubscriptionTitle', 'Claude subscription key detected')}
				>
					{claudeSubscriptionWarning(selectedModelConfig, providers)}
				</StatusBanner>
			) : null}
			{error ? (
				<StatusBanner
					state="bad"
					title={t('playground.requestFailedTitle', 'Playground request failed')}
				>
					{error}
				</StatusBanner>
			) : null}
			{corsSaveError ? (
				<StatusBanner state="bad" title={t('playground.corsUpdateFailed', 'CORS update failed')}>
					{corsSaveError}
				</StatusBanner>
			) : null}
			<section className="playground-shell">
				<Panel className="playground-config-panel">
					<div className="section-heading">
						<h3>{t('playground.configuration', 'Configuration')}</h3>
					</div>
					<div className="playground-setup-bar">
						<div className="playground-control-row">
							<FieldGroup label={t('playground.model', 'Model')}>
								<Dropdown
									ariaLabel={t('playground.model', 'Model')}
									value={selectedModel}
									placeholder={t('playground.noModels', 'No models')}
									searchable
									options={modelOptions.map(item => ({
										value: item.value,
										label: item.kind === 'model' ? modelLabel(item.config) : item.name,
										description: item.description,
										icon: item.icon,
										searchText: item.searchText
									}))}
									onChange={value => {
										setModel(value);
										setSpecificModel('');
									}}
								/>
							</FieldGroup>
							{selectedModelConfig && isWildcardModelName(selectedModelConfig.name) ? (
								<Field
									label={t('playground.specificModel', 'Specific model')}
									hint={t(
										'playground.specificModelHint',
										'Model uses a wildcard; specify the specific model.'
									)}
								>
									{(id, hintId) => (
										<WildcardModelSelector
											id={id}
											ariaLabel={t('playground.specificModel', 'Specific model')}
											aria-describedby={hintId}
											model={selectedModelConfig}
											value={specificModel}
											provider={selectedCatalogProvider}
											onChange={setSpecificModel}
										/>
									)}
								</Field>
							) : (
								<div aria-hidden="true" />
							)}
						</div>
						<div className="playground-control-row">
							<FieldGroup label={t('playground.virtualApiKey', 'Virtual API key')}>
								<Dropdown
									ariaLabel={t('playground.virtualApiKey', 'Virtual API key')}
									value={
										apiKeyMode === 'saved' && rawVirtualKeys.length > 0
											? selectedKeyOptionRef
											: '__raw__'
									}
									options={[
										...rawVirtualKeys.map((item, index) => ({
											value: virtualKeyStorageRef(item, index),
											label: keyLabel(item),
											icon: <KeyRound size={16} />
										})),
										{
											value: '__raw__',
											label: t('playground.rawValue', 'Raw value'),
											icon: <TextCursorInput size={16} />
										}
									]}
									onChange={next => {
										if (next === '__raw__') {
											setApiKeyMode('raw');
										} else {
											setApiKeyMode('saved');
											setSelectedKeyRef(next);
										}
									}}
								/>
							</FieldGroup>
							{apiKeyMode === 'raw' || rawVirtualKeys.length === 0 ? (
								<Field label={t('playground.rawApiKey', 'Raw API key')}>
									<Input
										value={apiKey}
										className="masked-secret-input"
										autoComplete="off"
										autoCorrect="off"
										autoCapitalize="none"
										data-1p-ignore="true"
										data-lpignore="true"
										data-form-type="other"
										name="agw-playground-raw-api-key"
										spellCheck={false}
										onChange={event => setApiKey(event.target.value)}
										placeholder={t('playground.optionalBearerToken', 'Optional Bearer token')}
									/>
								</Field>
							) : (
								<div aria-hidden="true" />
							)}
						</div>
						{mcpServerCount > 0 ? (
							<div className="playground-tool-cell">
								<Checkbox
									className="option-checkbox"
									checked={mcpEnabled}
									onChange={event => setMcpEnabled(event.target.checked)}
								>
									<span>
										<strong>
											{t(
												'playground.includeMcpTools',
												`Include MCP tools (${mcpServerCount} ${
													mcpServerCount === 1 ? 'server' : 'servers'
												})`,
												{ count: mcpServerCount }
											)}
										</strong>
										<small>
											{t(
												'playground.includeMcpToolsHint',
												'Let the model call tools exposed by the MCP gateway.'
											)}
										</small>
									</span>
								</Checkbox>
							</div>
						) : null}
					</div>
					<details
						className="system-prompt-details"
						open={systemOpen}
						onToggle={event => setSystemOpen(event.currentTarget.open)}
					>
						<summary>
							<span>{t('playground.systemPrompt', 'System prompt')}</span>
							<small>
								{system.trim()
									? truncateOneLine(system, 96)
									: t('playground.noSystemPrompt', 'No system prompt')}
							</small>
							<ChevronDown size={16} />
						</summary>
						<Field label={t('playground.systemPrompt', 'System prompt')}>
							<Input.TextArea
								rows={4}
								value={system}
								onChange={event => setSystem(event.target.value)}
							/>
						</Field>
					</details>
				</Panel>
				<Panel className="playground-chat-panel">
					{runSteps.length ? <RunTimeline steps={runSteps} /> : null}
					<div className="mini-chat">
						{messages.length === 0 && !loading ? (
							<div className="chat-empty">{t('playground.noMessages', 'No messages yet.')}</div>
						) : (
							messages.map((message, index) => (
								<ChatMessageView message={message} key={messageKeys[index]} />
							))
						)}
						{loading ? (
							<div className="chat-message user pending">
								<div className="chat-avatar">
									<User size={16} />
								</div>
								<div className="chat-bubble">
									<Loader2 className="spin" size={15} />
									{t('playground.sending', 'Sending')}
								</div>
							</div>
						) : null}
					</div>
					<Field label={t('playground.userMessage', 'User message')}>
						<Input.TextArea
							rows={6}
							value={prompt}
							onChange={event => setPrompt(event.target.value)}
							onKeyDown={event => {
								if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
									event.preventDefault();
									if (sendBlockers.length === 0) void send();
								}
							}}
							placeholder={t('playground.askTestQuestion', 'Ask a test question...')}
						/>
					</Field>
					<div className="button-row">
						<Button
							type="primary"
							icon={<Send size={16} />}
							disabled={sendBlockers.length > 0}
							onClick={send}
						>
							{t('playground.send', 'Send')}
						</Button>
						<Button
							disabled={loading || messages.length === 0}
							onClick={() => {
								setMessages([]);
								setRunSteps([]);
								setPrompt('');
							}}
						>
							{t('playground.clear', 'Clear')}
						</Button>
					</div>
					{sendBlockers.length ? (
						<div className="playground-send-blockers">
							{sendBlockers.map(blocker => (
								<span key={blocker}>{blocker}</span>
							))}
						</div>
					) : null}
				</Panel>
			</section>
		</div>
	);
}

function storedApiKeyMode(): 'saved' | 'raw' {
	return localStorage.getItem(storageKeys.apiKeyMode) === 'raw' ? 'raw' : 'saved';
}

function virtualKeyStorageRef(key: { metadata?: unknown }, index: number) {
	const metadata =
		key.metadata && typeof key.metadata === 'object' && !Array.isArray(key.metadata)
			? (key.metadata as Record<string, unknown>)
			: {};
	const name =
		typeof metadata.name === 'string' && metadata.name.trim() ? metadata.name.trim() : '';
	return name ? `name:${name}` : `index:${index}`;
}

function queryModel() {
	return new URLSearchParams(window.location.search).get('model');
}

function playgroundRequestModel(
	option: RequestModelOption | undefined,
	selectedModel: string,
	specificModel: string,
	providers: LlmProvider[]
) {
	if (option?.kind === 'virtual') return selectedModel;
	if (option?.kind !== 'model') return resolveModelName(undefined, specificModel, providers);
	const normalized = normalizedSpecificModel(option.config, specificModel);
	if (isWildcardModelName(option.config.name) && !normalized) return '';
	return resolveModelName(option.config, normalized, providers);
}

function normalizedSpecificModel(model: LlmModel, specificModel: string) {
	if (!isWildcardModelName(model.name)) return specificModel;
	const trimmed = specificModel.trim();
	return wildcardMatchesModel(model.name, trimmed) ? trimmed : '';
}

function ChatMessageView(props: { message: ChatMessage }) {
	const { t } = useI18n();
	const message = props.message;
	const Icon = message.role === 'assistant' ? Bot : message.role === 'tool' ? Braces : User;
	const inspectValue = message.raw
		? { message: toOpenAiMessages([message])[0], raw: message.raw }
		: { message: toOpenAiMessages([message])[0] };
	return (
		<div className={`chat-message ${message.role}`}>
			<div className="chat-avatar">
				<Icon size={16} />
			</div>
			<div className="chat-bubble">
				{message.role === 'assistant' && message.tool_calls?.length ? (
					<ToolCallSummary message={message} />
				) : message.role === 'tool' ? (
					<ToolResultSummary message={message} />
				) : (
					message.content
				)}
				{message.meta ? <MessageMetaChips meta={message.meta} /> : null}
				<details className="message-inspector">
					<summary>{t('playground.inspect', 'Inspect')}</summary>
					<JsonBlock value={inspectValue} />
				</details>
			</div>
		</div>
	);
}

function MessageMetaChips(props: { meta: MessageMeta }) {
	const { t } = useI18n();
	const maybeChips: Array<{
		key: string;
		label: string;
		icon: ReactNode;
	} | null> = [
		props.meta.provider
			? { key: 'provider', label: props.meta.provider, icon: <Bot size={13} /> }
			: null,
		props.meta.status
			? { key: 'status', label: props.meta.status, icon: <Braces size={13} /> }
			: null,
		props.meta.model
			? { key: 'model', label: props.meta.model, icon: <GitBranch size={13} /> }
			: null,
		props.meta.latencyMs !== undefined
			? {
					key: 'latency',
					label: `${formatLatency(props.meta.latencyMs)}`,
					icon: <Clock3 size={13} />
				}
			: null,
		props.meta.totalTokens !== undefined
			? {
					key: 'tokens',
					label: formatTokenMeta(props.meta, t),
					icon: <Hash size={13} />
				}
			: null,
		props.meta.cost !== undefined
			? {
					key: 'cost',
					label: formatCost(props.meta.cost),
					icon: <Braces size={13} />
				}
			: null
	];
	const chips = maybeChips.filter((item): item is { key: string; label: string; icon: ReactNode } =>
		Boolean(item)
	);
	if (!chips.length) return null;
	return (
		<div className="message-meta-chips">
			{chips.map(chip => (
				<Tag key={chip.key} icon={chip.icon}>
					{chip.label}
				</Tag>
			))}
		</div>
	);
}

function RunTimeline(props: { steps: RunStep[] }) {
	const keys = contentKeys(props.steps.map(step => step.label));
	return (
		<div className="playground-run-timeline">
			{props.steps.map((step, index) => (
				<div className={`run-step ${step.state}`} key={keys[index]}>
					<span className="run-step-dot">
						{step.state === 'active' ? <Loader2 className="spin" size={12} /> : null}
					</span>
					<span>{step.label}</span>
				</div>
			))}
		</div>
	);
}

function ToolCallSummary(props: { message: ChatMessage }) {
	const { t } = useI18n();
	return (
		<div className="tool-call-summary">
			{props.message.content.trim() ? <p>{props.message.content}</p> : null}
			{props.message.tool_calls?.map(call => (
				<div className="tool-call-row" key={call.id}>
					<Tag>{t('playground.toolCall', 'Tool call')}</Tag>
					<strong>{call.function?.name || t('playground.unknown', 'unknown')}</strong>
					<small>{summarizeValue(parseToolArguments(call.function?.arguments), t)}</small>
				</div>
			))}
		</div>
	);
}

function ToolResultSummary(props: { message: ChatMessage }) {
	const { t } = useI18n();
	return (
		<div className="tool-call-summary">
			<div className="tool-call-row">
				<Tag>{t('playground.toolResult', 'Tool result')}</Tag>
				<strong>{props.message.name || t('playground.unknown', 'unknown')}</strong>
				<small>{summarizeToolResult(props.message.content, t)}</small>
			</div>
		</div>
	);
}

function assistantText(response: unknown) {
	return assistantContent(response) || JSON.stringify(response, null, 2);
}

function assistantContent(response: unknown) {
	if (response && typeof response === 'object') {
		const choices = (response as { choices?: unknown }).choices;
		if (Array.isArray(choices)) {
			const first = choices[0] as
				| {
						message?: { content?: unknown };
						delta?: { content?: unknown };
						text?: unknown;
				  }
				| undefined;
			const content = first?.message?.content ?? first?.delta?.content ?? first?.text;
			if (typeof content === 'string' && content.trim()) return content;
		}
	}
	return '';
}

function responseMeta(
	response: unknown,
	model: string,
	provider: string | undefined,
	latencyMs: number
): MessageMeta {
	const usage = extractUsage(response);
	const cost = extractCost(response);
	return {
		status: 'OK',
		model,
		provider,
		latencyMs,
		inputTokens: usage.inputTokens,
		outputTokens: usage.outputTokens,
		totalTokens: usage.totalTokens,
		cost
	};
}

function extractUsage(response: unknown) {
	if (!response || typeof response !== 'object') return {};
	const usage = (response as { usage?: unknown }).usage;
	if (!usage || typeof usage !== 'object' || Array.isArray(usage)) return {};
	const record = usage as Record<string, unknown>;
	const inputTokens = numberValue(
		record.prompt_tokens ?? record.input_tokens ?? record.inputTokens
	);
	const outputTokens = numberValue(
		record.completion_tokens ?? record.output_tokens ?? record.outputTokens
	);
	const totalTokens =
		numberValue(record.total_tokens ?? record.totalTokens) ??
		addOptional(inputTokens, outputTokens);
	return { inputTokens, outputTokens, totalTokens };
}

function extractCost(response: unknown) {
	if (!response || typeof response !== 'object') return undefined;
	const direct = numberValue((response as { cost?: unknown }).cost);
	if (direct !== undefined) return direct;
	const usage = (response as { usage?: unknown }).usage;
	if (usage && typeof usage === 'object' && !Array.isArray(usage)) {
		return numberValue((usage as Record<string, unknown>).cost);
	}
	return undefined;
}

function toolToOpenAiFunction(tool: PlaygroundTool) {
	return {
		type: 'function',
		function: {
			name: tool.functionName,
			description: tool.description || `MCP tool ${tool.name}`,
			parameters: normalizeInputSchema(tool.inputSchema)
		}
	};
}

function normalizeInputSchema(schema: unknown) {
	if (schema && typeof schema === 'object' && !Array.isArray(schema)) return schema;
	return { type: 'object', properties: {} };
}

function toFunctionName(name: string) {
	const normalized = name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
	return normalized || 'mcp_tool';
}

function extractToolCalls(response: unknown): ToolCall[] {
	if (!response || typeof response !== 'object') return [];
	const choices = (response as { choices?: unknown }).choices;
	if (!Array.isArray(choices)) return [];
	const first = choices[0] as { message?: { tool_calls?: unknown } } | undefined;
	const calls = first?.message?.tool_calls;
	if (!Array.isArray(calls)) return [];
	return calls.filter((call): call is ToolCall =>
		Boolean(call && typeof call === 'object' && typeof (call as { id?: unknown }).id === 'string')
	);
}

function toOpenAiMessages(messages: ChatMessage[]) {
	return messages.map(message => {
		if (message.role === 'assistant') {
			return {
				role: message.role,
				content: message.content,
				...(message.tool_calls?.length ? { tool_calls: message.tool_calls } : {})
			};
		}
		if (message.role === 'tool') {
			return {
				role: message.role,
				tool_call_id: message.tool_call_id,
				name: message.name,
				content: message.content
			};
		}
		return {
			role: message.role,
			content: message.content
		};
	});
}

function sendReadinessBlockers(
	args: {
		loading: boolean;
		displayRequestModel: string;
		prompt: string;
		modelOptionsCount: number;
		selectedKeyValue: string;
		apiKeyMode: 'saved' | 'raw';
		virtualKeysCount: number;
	},
	t: Translate
) {
	const blockers: string[] = [];
	if (args.loading)
		blockers.push(t('playground.blockers.requestInProgress', 'Request in progress'));
	if (args.modelOptionsCount === 0)
		blockers.push(t('playground.blockers.configureModelFirst', 'Configure a model first'));
	if (!args.displayRequestModel)
		blockers.push(t('playground.blockers.selectConcreteModel', 'Select a concrete model'));
	return blockers;
}

async function executeToolCalls(
	calls: ToolCall[],
	tools: PlaygroundTool[],
	baseUrl: string,
	sessionId: string,
	bearerToken: string,
	setSessionId: (value: string) => void
) {
	const executions: ToolExecution[] = [];
	let activeSessionId =
		sessionId ||
		(await initializeMcpSession(baseUrl, 'agentgateway-ui-llm-playground', sessionId, bearerToken));
	setSessionId(activeSessionId);
	for (const call of calls) {
		const functionName = call.function?.name ?? '';
		const tool = tools.find(
			candidate => candidate.functionName === functionName || candidate.name === functionName
		);
		const args = parseToolArguments(call.function?.arguments);
		const response = await sendMcpJsonRpc({
			baseUrl,
			sessionId: activeSessionId,
			bearerToken,
			body: {
				jsonrpc: '2.0',
				id: nextRpcId(),
				method: 'tools/call',
				params: {
					name: tool?.name ?? functionName,
					arguments: args
				}
			}
		});
		if (response.sessionId) {
			activeSessionId = response.sessionId;
			setSessionId(response.sessionId);
		}
		executions.push({ call, tool, arguments: args, result: response.body });
	}
	return executions;
}

function parseToolArguments(value: string | undefined) {
	if (!value?.trim()) return {};
	const parsed = JSON.parse(value) as unknown;
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
	return parsed;
}

function toolResultText(result: unknown) {
	const payload =
		result && typeof result === 'object'
			? ((result as { result?: unknown }).result ?? result)
			: result;
	return typeof payload === 'string' ? payload : JSON.stringify(payload);
}

function summarizeToolResult(value: string, t: Translate) {
	try {
		const parsed = JSON.parse(value) as unknown;
		if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
			const content = (parsed as { content?: unknown }).content;
			if (Array.isArray(content)) {
				const text = content
					.map(item =>
						item && typeof item === 'object' ? (item as { text?: unknown }).text : undefined
					)
					.find((item): item is string => typeof item === 'string' && item.trim().length > 0);
				if (text) return truncateOneLine(text, 160);
			}
		}
		return summarizeValue(parsed, t);
	} catch {
		return truncateOneLine(value, 160);
	}
}

function summarizeValue(value: unknown, t: Translate) {
	if (
		!value ||
		(typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0)
	) {
		return t('playground.noArguments', 'no arguments');
	}
	return truncateOneLine(typeof value === 'string' ? value : JSON.stringify(value), 160);
}

function numberValue(value: unknown) {
	return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function addOptional(first: number | undefined, second: number | undefined) {
	if (first === undefined && second === undefined) return undefined;
	return (first ?? 0) + (second ?? 0);
}

function formatLatency(value: number) {
	return value >= 1000 ? `${(value / 1000).toFixed(value >= 10_000 ? 0 : 1)}s` : `${value}ms`;
}

function formatNumber(value: number) {
	return new Intl.NumberFormat().format(value);
}

function formatTokenMeta(meta: MessageMeta, t: Translate) {
	if (meta.inputTokens !== undefined || meta.outputTokens !== undefined) {
		return t('playground.meta.tokensInOut', '{input} in · {output} out', {
			input: formatNumber(meta.inputTokens ?? 0),
			output: formatNumber(meta.outputTokens ?? 0)
		});
	}
	return t('playground.meta.tokensTotal', '{count} tokens', {
		count: formatNumber(meta.totalTokens ?? 0)
	});
}

function formatCost(value: number) {
	return new Intl.NumberFormat(undefined, {
		style: 'currency',
		currency: 'USD',
		minimumFractionDigits: 2,
		maximumFractionDigits: 2
	}).format(value);
}

function truncateOneLine(value: string, max: number) {
	const line = value.replace(/\s+/g, ' ').trim();
	return line.length > max ? `${line.slice(0, max - 1)}...` : line;
}
