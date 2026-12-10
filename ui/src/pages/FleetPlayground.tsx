import { Button, Input, List, Radio, Select, Space, Switch, Tag } from 'antd';
import { RefreshCw, Send } from 'lucide-react';
import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
	type A2aCard,
	type A2aTask,
	type FleetAgent,
	fetchAgentCard,
	isTerminalState,
	listAgents,
	messageSend,
	tasksCancel,
	tasksGet
} from '@/api/fleetApi';
import {
	EmptyState,
	Field,
	JsonBlock,
	PageHeader,
	Panel,
	StatusBanner
} from '@/components/Primitives';
import { useStoredStringState } from '@/hooks';
import { useI18n } from '@/i18n';

type DispatchMode = 'gateway' | 'direct';

type TrackedTask = {
	key: string;
	taskId: string;
	agentId: string;
	skill: string;
	mode: DispatchMode;
	baseUrl: string;
	prompt: string;
	sentAt: number;
	task?: A2aTask;
	sendError?: string;
	pollError?: string;
};

const AGENT_STATUS_COLOR: Record<string, string> = {
	online: 'green',
	draining: 'orange',
	paused: 'gold',
	offline: 'default'
};

const TASK_STATE_COLOR: Record<string, string> = {
	submitted: 'default',
	working: 'processing',
	'input-required': 'warning',
	completed: 'success',
	failed: 'error',
	canceled: 'warning',
	rejected: 'error'
};

function errMsg(err: unknown) {
	return err instanceof Error ? err.message : String(err);
}

function secondsLabel(fromMs: number, nowMs: number) {
	return Math.max(0, Math.round((nowMs - fromMs) / 1000));
}

function timeAgo(iso: string, nowMs: number) {
	const ts = Date.parse(iso);
	return Number.isNaN(ts) ? '-' : `${secondsLabel(ts, nowMs)}s`;
}

function artifactText(task: A2aTask | undefined): string {
	if (!task?.artifacts?.length) return '';
	return task.artifacts
		.flatMap(a => (a.parts ?? []).map(p => p.text ?? ''))
		.filter(Boolean)
		.join('\n');
}

function statusMessageText(task: A2aTask | undefined): string {
	return (
		task?.status?.message?.parts
			?.map(p => p.text ?? '')
			.filter(Boolean)
			.join('\n') ?? ''
	);
}

const rowStyle: CSSProperties = {
	display: 'flex',
	gap: 10,
	alignItems: 'center',
	padding: '6px 4px',
	borderBottom: '1px solid rgba(128, 128, 128, 0.15)'
};

const mutedStyle: CSSProperties = { opacity: 0.65, fontSize: 12 };

const sectionTitleStyle: CSSProperties = { fontWeight: 600, marginBottom: 8 };

export function FleetPlaygroundPage() {
	const { t } = useI18n();

	// ---- registry connection (persisted to localStorage) ----
	const [registryUrl, setRegistryUrl] = useStoredStringState('fleetRegistryUrl', '');
	const [registryToken, setRegistryToken] = useStoredStringState('fleetRegistryToken', '');
	const [autoRefresh, setAutoRefresh] = useState(true);

	const [agents, setAgents] = useState<FleetAgent[]>([]);
	const [loadState, setLoadState] = useState<'idle' | 'loading' | 'ok' | 'error'>('idle');
	const [loadError, setLoadError] = useState('');
	const [siteFilter, setSiteFilter] = useState('');
	const [capFilter, setCapFilter] = useState('');

	// 1s ticker keeps elapsed/heartbeat labels fresh.
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const id = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(id);
	}, []);

	const refresh = useCallback(
		async (silent: boolean) => {
			const base = registryUrl.trim();
			if (!base) {
				setLoadState('error');
				setLoadError(t('fleet.registry.urlEmpty', 'Set the registry URL first.'));
				return;
			}
			if (!silent) setLoadState('loading');
			try {
				const list = await listAgents(base, registryToken, {
					site: siteFilter || undefined,
					capability: capFilter || undefined
				});
				setAgents(list);
				setLoadState('ok');
				setLoadError('');
			} catch (err) {
				setLoadState('error');
				setLoadError(errMsg(err));
			}
		},
		[registryUrl, registryToken, siteFilter, capFilter, t]
	);

	// Refetch whenever URL/filters change; silent poll while auto-refresh is on.
	useEffect(() => {
		void refresh(false);
	}, [refresh]);
	useEffect(() => {
		if (!autoRefresh) return;
		const id = window.setInterval(() => void refresh(true), 5000);
		return () => window.clearInterval(id);
	}, [autoRefresh, refresh]);

	const siteOptions = useMemo(() => [...new Set(agents.map(a => a.site))].sort(), [agents]);
	const capOptions = useMemo(
		() => [...new Set(agents.flatMap(a => a.capabilities))].sort(),
		[agents]
	);
	const onlineAgents = useMemo(() => agents.filter(a => a.status === 'online'), [agents]);

	// ---- dispatch selection ----
	const [selectedAgentId, setSelectedAgentId] = useState('');
	const [dispatchMode, setDispatchMode] = useState<DispatchMode>('gateway');
	const [skill, setSkill] = useState('');
	const [prompt, setPrompt] = useState('');
	const [sending, setSending] = useState(false);
	const [dispatchError, setDispatchError] = useState('');

	const [card, setCard] = useState<A2aCard | null>(null);
	const [cardState, setCardState] = useState<'idle' | 'loading' | 'ok' | 'error'>('idle');
	const [cardError, setCardError] = useState('');

	const selectedAgent = useMemo(
		() => agents.find(a => a.id === selectedAgentId) ?? null,
		[agents, selectedAgentId]
	);

	const dispatchBaseUrl = useMemo(() => {
		if (!selectedAgent) return '';
		if (dispatchMode === 'gateway') return selectedAgent.a2aUrl ?? '';
		return `http://${selectedAgent.endpoint}`;
	}, [selectedAgent, dispatchMode]);

	const loadCard = useCallback(async () => {
		if (!dispatchBaseUrl) return;
		setCardState('loading');
		try {
			const c = await fetchAgentCard(dispatchBaseUrl);
			setCard(c);
			setCardState('ok');
			setCardError('');
			setSkill(prev => {
				const ids = (c.skills ?? []).map(s => s.id);
				return ids.includes(prev) ? prev : (ids[0] ?? '');
			});
		} catch (err) {
			setCard(null);
			setCardState('error');
			setCardError(errMsg(err));
		}
	}, [dispatchBaseUrl]);

	useEffect(() => {
		setCard(null);
		setCardState('idle');
		setCardError('');
		setSkill('');
		if (dispatchBaseUrl) void loadCard();
	}, [dispatchBaseUrl, loadCard]);

	// ---- task monitor ----
	const [tasks, setTasks] = useState<TrackedTask[]>([]);
	const [selectedTaskKey, setSelectedTaskKey] = useState('');

	const tasksRef = useRef(tasks);
	tasksRef.current = tasks;

	const updateTask = useCallback((key: string, patch: Partial<TrackedTask>) => {
		setTasks(prev => prev.map(tk => (tk.key === key ? { ...tk, ...patch } : tk)));
	}, []);

	// One interval polls every non-terminal task; no dependency churn.
	useEffect(() => {
		const id = window.setInterval(async () => {
			const actives = tasksRef.current.filter(
				tk => tk.taskId && !tk.sendError && !isTerminalState(tk.task?.status?.state)
			);
			for (const tk of actives) {
				try {
					const task = await tasksGet(tk.baseUrl, tk.taskId);
					updateTask(tk.key, { task, pollError: undefined });
				} catch (err) {
					updateTask(tk.key, { pollError: errMsg(err) });
				}
			}
		}, 1500);
		return () => window.clearInterval(id);
	}, [updateTask]);

	const sendTask = async () => {
		setDispatchError('');
		if (!selectedAgent) {
			setDispatchError(t('fleet.dispatch.needAgent', 'Select an agent from the fleet list first.'));
			return;
		}
		if (!dispatchBaseUrl) {
			setDispatchError(
				t(
					'fleet.dispatch.needGatewayUrl',
					'This agent has no gateway entry URL (registry GATEWAY_ENTRY_URLS not configured); switch to direct mode.'
				)
			);
			return;
		}
		if (!prompt.trim()) {
			setDispatchError(t('fleet.dispatch.needPrompt', 'Task prompt is empty.'));
			return;
		}
		const key = `k-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
		setTasks(prev =>
			[
				{
					key,
					taskId: '',
					agentId: selectedAgent.id,
					skill,
					mode: dispatchMode,
					baseUrl: dispatchBaseUrl,
					prompt: prompt.trim(),
					sentAt: Date.now()
				} satisfies TrackedTask,
				...prev
			].slice(0, 30)
		);
		setSelectedTaskKey(key);
		setSending(true);
		try {
			const task = await messageSend(dispatchBaseUrl, skill, prompt.trim());
			updateTask(key, { taskId: task.id, task });
			setPrompt('');
		} catch (err) {
			updateTask(key, { sendError: errMsg(err) });
		} finally {
			setSending(false);
		}
	};

	const cancelTask = async (tk: TrackedTask) => {
		try {
			const task = await tasksCancel(tk.baseUrl, tk.taskId);
			updateTask(tk.key, { task });
		} catch (err) {
			updateTask(tk.key, { pollError: errMsg(err) });
		}
	};

	const selectedTask = useMemo(
		() => tasks.find(tk => tk.key === selectedTaskKey) ?? tasks[0] ?? null,
		[tasks, selectedTaskKey]
	);

	return (
		<div className="page-stack">
			<PageHeader
				title={t('fleet.page.title', 'A2A Fleet Playground')}
				description={t(
					'fleet.page.description',
					'Connect to the agent fleet registry, inspect runners across sites, and dispatch A2A tasks through the gateway.'
				)}
				actions={
					<Space>
						<Space size={6}>
							<span style={mutedStyle}>{t('fleet.registry.autoRefresh', 'Auto refresh')}</span>
							<Switch size="small" checked={autoRefresh} onChange={setAutoRefresh} />
						</Space>
						<Button
							icon={<RefreshCw size={14} />}
							loading={loadState === 'loading'}
							onClick={() => void refresh(false)}
						>
							{t('fleet.registry.refresh', 'Refresh')}
						</Button>
					</Space>
				}
			/>

			<Panel>
				<div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
					<div style={{ flex: '2 1 340px', minWidth: 260 }}>
						<Field label={t('fleet.registry.url', 'Registry URL')}>
							{(id: string) => (
								<Input
									id={id}
									value={registryUrl}
									placeholder={t('fleet.registry.urlPlaceholder', 'http://192.168.0.253:8700')}
									onChange={e => setRegistryUrl(e.target.value)}
									onPressEnter={() => void refresh(false)}
									allowClear
								/>
							)}
						</Field>
					</div>
					<div style={{ flex: '1 1 240px', minWidth: 200 }}>
						<Field label={t('fleet.registry.token', 'Registry Token')}>
							{(id: string) => (
								<Input.Password
									id={id}
									value={registryToken}
									onChange={e => setRegistryToken(e.target.value)}
									onPressEnter={() => void refresh(false)}
									autoComplete="off"
								/>
							)}
						</Field>
					</div>
				</div>
				{loadState === 'error' && loadError ? (
					<StatusBanner state="bad" title={t('fleet.registry.loadFailed', 'Load failed')}>
						{loadError}
					</StatusBanner>
				) : null}
				{loadState === 'ok' ? (
					<StatusBanner
						state="ok"
						title={t('fleet.registry.connected', 'Connected, {count} agents', {
							count: agents.length
						})}
					/>
				) : null}
			</Panel>

			<div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'flex-start' }}>
				<Panel>
					<div style={sectionTitleStyle}>{t('fleet.agents.title', 'Agent fleet')}</div>
					<Space wrap size={8} style={{ marginBottom: 8 }}>
						<Select
							size="small"
							style={{ minWidth: 130 }}
							value={siteFilter || undefined}
							placeholder={t('fleet.filter.site', 'Site')}
							allowClear
							options={siteOptions.map(s => ({ value: s, label: s }))}
							onChange={v => setSiteFilter(v ?? '')}
						/>
						<Select
							size="small"
							style={{ minWidth: 150 }}
							value={capFilter || undefined}
							placeholder={t('fleet.filter.capability', 'Capability')}
							allowClear
							options={capOptions.map(s => ({ value: s, label: s }))}
							onChange={v => setCapFilter(v ?? '')}
						/>
					</Space>
					{agents.length === 0 && loadState !== 'loading' ? (
						<EmptyState
							title={t('fleet.agents.empty', 'No agents')}
							description={t(
								'fleet.agents.emptyHint',
								'Check the registry URL and that site runners are up and registered.'
							)}
						/>
					) : (
						<List
							size="small"
							dataSource={agents}
							renderItem={a => (
								<List.Item
									actions={[
										<Button
											key="dispatch"
											size="small"
											type={selectedAgentId === a.id ? 'primary' : 'default'}
											onClick={() => setSelectedAgentId(a.id)}
										>
											{t('fleet.agent.dispatch', 'Dispatch')}
										</Button>
									]}
								>
									<List.Item.Meta
										title={
											<Space size={6}>
												<Tag color={AGENT_STATUS_COLOR[a.status] ?? 'default'}>
													{t(`fleet.status.${a.status}`, a.status)}
												</Tag>
												<strong>{a.name || a.id}</strong>
												<span style={mutedStyle}>{a.site}</span>
											</Space>
										}
										description={
											<Space size={6} wrap>
												<span style={mutedStyle}>
													{a.id} · {t('fleet.agent.load', 'Load')} {a.busyTasks}/{a.capacity} ·{' '}
													{t('fleet.agent.heartbeat', 'Heartbeat')} {timeAgo(a.lastHeartbeat, now)}
												</span>
												{a.capabilities.map(c => (
													<Tag key={c} style={{ fontSize: 11 }}>
														{c}
													</Tag>
												))}
											</Space>
										}
									/>
								</List.Item>
							)}
						/>
					)}
				</Panel>

				<Panel>
					<div style={sectionTitleStyle}>{t('fleet.dispatch.title', 'Task dispatch')}</div>
					<Field label={t('fleet.dispatch.agent', 'Target agent')}>
						{(id: string) => (
							<Select
								id={id}
								style={{ width: '100%' }}
								value={selectedAgentId || undefined}
								placeholder="agent-id"
								showSearch
								options={onlineAgents.map(a => ({
									value: a.id,
									label: `${a.id} (${a.site})`
								}))}
								onChange={v => setSelectedAgentId(v ?? '')}
							/>
						)}
					</Field>
					<Field label={t('fleet.dispatch.mode', 'Path')}>
						{() => (
							<Radio.Group
								size="small"
								optionType="button"
								value={dispatchMode}
								onChange={e => setDispatchMode(e.target.value as DispatchMode)}
								options={[
									{ label: t('fleet.dispatch.mode.gateway', 'Via gateway'), value: 'gateway' },
									{ label: t('fleet.dispatch.mode.direct', 'Direct to runner'), value: 'direct' }
								]}
							/>
						)}
					</Field>
					<Field label={t('fleet.dispatch.skill', 'Skill')}>
						{(id: string) => (
							<Select
								id={id}
								style={{ width: '100%' }}
								value={skill || undefined}
								placeholder={t('fleet.dispatch.skillAuto', 'auto (first adapter)')}
								allowClear
								loading={cardState === 'loading'}
								options={(card?.skills ?? []).map(s => ({
									value: s.id,
									label: s.description ? `${s.id} — ${s.description}` : s.id
								}))}
								onChange={v => setSkill(v ?? '')}
							/>
						)}
					</Field>
					{cardState === 'error' && cardError ? (
						<StatusBanner state="warn" title={t('fleet.card.error', 'Agent card failed to load')}>
							{cardError}
						</StatusBanner>
					) : null}
					{card ? (
						<details style={{ marginBottom: 8 }}>
							<summary style={{ cursor: 'pointer', ...mutedStyle }}>
								{t('fleet.card.title', 'Agent Card')}
							</summary>
							<JsonBlock value={card} />
						</details>
					) : null}
					<Field label={t('fleet.dispatch.prompt', 'Task prompt')}>
						{(id: string) => (
							<Input.TextArea
								id={id}
								rows={4}
								value={prompt}
								placeholder={t(
									'fleet.dispatch.promptPlaceholder',
									'Describe the coding task, e.g. fix the login page layout and commit.'
								)}
								onChange={e => setPrompt(e.target.value)}
							/>
						)}
					</Field>
					{dispatchMode === 'gateway' && selectedAgent && !selectedAgent.a2aUrl ? (
						<StatusBanner
							state="warn"
							title={t('fleet.dispatch.needGatewayUrl', 'No gateway entry URL configured')}
						>
							{t(
								'fleet.dispatch.needGatewayUrl',
								'This agent has no gateway entry URL (registry GATEWAY_ENTRY_URLS not configured); switch to direct mode.'
							)}
						</StatusBanner>
					) : null}
					{dispatchError ? <StatusBanner state="warn" title={dispatchError} /> : null}
					<Button
						type="primary"
						icon={<Send size={14} />}
						loading={sending}
						onClick={() => void sendTask()}
					>
						{t('fleet.dispatch.send', 'Send task')}
					</Button>
				</Panel>
			</div>

			<Panel>
				<div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
					<div style={sectionTitleStyle}>{t('fleet.tasks.title', 'Task monitor')}</div>
					{tasks.length > 0 ? (
						<Button
							size="small"
							onClick={() => {
								setTasks([]);
								setSelectedTaskKey('');
							}}
						>
							{t('fleet.tasks.clear', 'Clear')}
						</Button>
					) : null}
				</div>
				{tasks.length === 0 ? (
					<EmptyState
						title={t('fleet.tasks.empty', 'No tasks')}
						description={t(
							'fleet.tasks.emptyHint',
							'Dispatched tasks appear here with live state and artifacts.'
						)}
					/>
				) : (
					<div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
						<div style={{ flex: '1 1 320px', minWidth: 280 }}>
							{tasks.map(tk => {
								const state = tk.task?.status?.state ?? (tk.sendError ? 'failed' : 'submitted');
								const active = tk.key === (selectedTask?.key ?? '');
								return (
									<button
										type="button"
										key={tk.key}
										style={{
											...rowStyle,
											width: '100%',
											appearance: 'none',
											font: 'inherit',
											color: 'inherit',
											textAlign: 'left',
											border: 'none',
											borderBottom: '1px solid rgba(128, 128, 128, 0.15)',
											background: active ? 'rgba(128, 128, 128, 0.12)' : 'transparent',
											cursor: 'pointer',
											borderRadius: 4
										}}
										onClick={() => setSelectedTaskKey(tk.key)}
									>
										<Tag color={TASK_STATE_COLOR[state] ?? 'default'}>
											{tk.sendError
												? t('fleet.tasks.state.failed', 'failed')
												: t(`fleet.tasks.state.${state}`, state)}
										</Tag>
										<div style={{ flex: 1, minWidth: 0 }}>
											<div style={{ fontSize: 12, fontFamily: 'monospace' }}>
												{tk.taskId || tk.prompt.slice(0, 40)}
											</div>
											<div style={mutedStyle}>
												{tk.agentId}
												{tk.skill ? ` · ${tk.skill}` : ''} ·{' '}
												{tk.mode === 'gateway'
													? t('fleet.tasks.viaGateway', 'via gateway')
													: t('fleet.tasks.viaDirect', 'direct')}{' '}
												· {secondsLabel(tk.sentAt, now)}s
											</div>
										</div>
									</button>
								);
							})}
						</div>
						<div style={{ flex: '2 1 420px', minWidth: 300 }}>
							{selectedTask ? (
								<TaskDetail
									tk={selectedTask}
									now={now}
									onCancel={() => void cancelTask(selectedTask)}
								/>
							) : null}
						</div>
					</div>
				)}
			</Panel>
		</div>
	);
}

function TaskDetail(props: { tk: TrackedTask; now: number; onCancel: () => void }) {
	const { t } = useI18n();
	const { tk, now, onCancel } = props;
	const state = tk.task?.status?.state;
	const terminal = isTerminalState(state);
	const artifact = artifactText(tk.task);
	const statusMsg = statusMessageText(tk.task);

	return (
		<div>
			<div
				style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 }}
			>
				<Tag color={TASK_STATE_COLOR[state ?? ''] ?? 'default'}>
					{state ? t(`fleet.tasks.state.${state}`, state) : tk.sendError ? 'error' : '…'}
				</Tag>
				<span style={mutedStyle}>
					{tk.taskId || '(sending)'} · {tk.agentId}
					{tk.skill ? ` · ${tk.skill}` : ''} ·{' '}
					{tk.mode === 'gateway'
						? t('fleet.tasks.viaGateway', 'via gateway')
						: t('fleet.tasks.viaDirect', 'direct')}
				</span>
				{!terminal && tk.taskId ? (
					<Button size="small" danger onClick={onCancel}>
						{t('fleet.tasks.cancel', 'Cancel task')}
					</Button>
				) : null}
				{!terminal ? (
					<span style={mutedStyle}>
						{t('fleet.tasks.runningSeconds', 'running {n}s', { n: secondsLabel(tk.sentAt, now) })}
					</span>
				) : null}
			</div>

			{tk.sendError ? (
				<StatusBanner state="bad" title={t('fleet.tasks.error', 'Error')}>
					{tk.sendError}
				</StatusBanner>
			) : null}
			{tk.pollError && !terminal ? (
				<StatusBanner state="warn" title={t('fleet.tasks.pollFailed', 'Poll failed')}>
					{tk.pollError}
				</StatusBanner>
			) : null}
			{statusMsg && terminal && state !== 'completed' ? (
				<StatusBanner
					state={state === 'canceled' ? 'warn' : 'bad'}
					title={statusMsg.slice(0, 80)}
				/>
			) : null}
			{tk.task?.contextId ? (
				<div style={{ ...mutedStyle, marginBottom: 6 }}>
					contextId: <code>{tk.task.contextId}</code>
				</div>
			) : null}

			<div style={{ ...mutedStyle, marginBottom: 4 }}>{t('fleet.tasks.artifact', 'Artifact')}</div>
			{artifact ? (
				<pre
					className="json-block"
					style={{ whiteSpace: 'pre-wrap', maxHeight: 320, overflow: 'auto' }}
				>
					{artifact}
				</pre>
			) : (
				<div style={mutedStyle}>{t('fleet.tasks.noArtifact', '(no artifacts)')}</div>
			)}

			<details style={{ marginTop: 8 }}>
				<summary style={{ cursor: 'pointer', ...mutedStyle }}>
					{t('fleet.rawJson', 'Raw JSON')}
				</summary>
				<JsonBlock value={tk.task ?? { prompt: tk.prompt }} />
			</details>
		</div>
	);
}
