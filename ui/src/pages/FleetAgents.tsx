import { useNavigate } from '@tanstack/react-router';
import {
	Button,
	Descriptions,
	Drawer,
	Input,
	Modal,
	Popconfirm,
	Select,
	Space,
	Switch,
	Table,
	Tag
} from 'antd';
import { Pause, Play, Plug, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { type CSSProperties, useCallback, useEffect, useMemo, useState } from 'react';

import {
	addStaticAgent,
	deregisterAgent,
	type FleetAgent,
	listAgents,
	pauseAgent,
	resumeAgent
} from '@/api/fleetApi';
import { CopyButton } from '@/components/CopyButton';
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

const AGENT_STATUS_COLOR: Record<string, string> = {
	online: 'green',
	draining: 'orange',
	paused: 'gold',
	offline: 'default'
};

const STATUS_ORDER = ['online', 'draining', 'paused', 'offline'] as const;

function errMsg(err: unknown) {
	return err instanceof Error ? err.message : String(err);
}

function parseTs(iso: string | undefined): number | null {
	if (!iso) return null;
	const ts = Date.parse(iso);
	// Go zero time ("0001-01-01T00:00:00Z") means "never set" (static agents)
	return Number.isNaN(ts) || ts < 0 ? null : ts;
}

function timeAgo(iso: string, nowMs: number) {
	const ts = parseTs(iso);
	return ts === null ? '-' : `${Math.max(0, Math.round((nowMs - ts) / 1000))}s`;
}

function leaseLabel(iso: string, nowMs: number) {
	const ts = parseTs(iso);
	if (ts === null) return '-';
	const sec = Math.round((ts - nowMs) / 1000);
	return sec > 0 ? `${sec}s` : 'expired';
}

function formatTime(iso: string) {
	const ts = parseTs(iso);
	return ts === null ? '-' : new Date(ts).toLocaleString();
}

const mutedStyle: CSSProperties = { opacity: 0.65, fontSize: 12 };

type GuideForm = { id: string; site: string; endpoint: string; adapter: string; command: string };

/** Adapter templates for the generated onboarding config. */
function guideAdapter(g: GuideForm): Record<string, unknown> {
	switch (g.adapter) {
		case 'codex':
			return {
				name: 'codex',
				type: 'codex',
				description: 'Codex CLI headless run (codex exec)',
				tags: ['coding', 'codex'],
				extraArgs: []
			};
		case 'command':
			return {
				name: 'custom',
				type: 'command',
				command: g.command.trim() || '<program>',
				argsTemplate: ['{{.task}}'],
				description: 'Custom CLI agent',
				tags: ['custom'],
				extraArgs: []
			};
		case 'mock':
			return {
				name: 'mock',
				type: 'mock',
				description: 'In-process mock adapter (testing)',
				tags: ['test'],
				mockDelaySeconds: 2
			};
		default:
			return {
				name: 'claude-code',
				type: 'claude',
				description: 'Claude Code headless session (claude -p)',
				tags: ['coding', 'claude'],
				extraArgs: []
			};
	}
}

/** 已接入 Agent 的展示与管理页：全量清单（含离线/暂停/静态）、健康度、网关路由，
 * 暂停/恢复/注销、新增静态 Agent 与 runner 接入指引。连接设置与演练场共用同一组
 * localStorage key。 */
export function FleetAgentsPage() {
	const { t } = useI18n();
	const navigate = useNavigate();

	// ---- registry connection (shared storage keys with the playground) ----
	const [registryUrl, setRegistryUrl] = useStoredStringState('fleetRegistryUrl', '');
	const [registryToken, setRegistryToken] = useStoredStringState('fleetRegistryToken', '');
	const [autoRefresh, setAutoRefresh] = useState(true);

	const [agents, setAgents] = useState<FleetAgent[]>([]);
	const [loadState, setLoadState] = useState<'idle' | 'loading' | 'ok' | 'error'>('idle');
	const [loadError, setLoadError] = useState('');

	// client-side filters; the list itself is fetched with status=all so the
	// filter dropdowns keep stable options while statuses churn
	const [statusFilter, setStatusFilter] = useState('');
	const [siteFilter, setSiteFilter] = useState('');
	const [search, setSearch] = useState('');

	const [actionError, setActionError] = useState('');
	const [detailAgentId, setDetailAgentId] = useState('');

	// ---- add static agent modal ----
	const [addOpen, setAddOpen] = useState(false);
	const [addForm, setAddForm] = useState({ id: '', name: '', site: '', endpoint: '', caps: '' });
	const [addError, setAddError] = useState('');
	const [adding, setAdding] = useState(false);

	// ---- runner onboarding guide modal ----
	const [guideOpen, setGuideOpen] = useState(false);
	const [guideForm, setGuideForm] = useState({
		id: '',
		site: '',
		endpoint: '',
		adapter: 'claude',
		command: ''
	});

	// 1s ticker keeps heartbeat/lease labels fresh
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
				const list = await listAgents(base, registryToken, { status: 'all' });
				setAgents(list);
				setLoadState('ok');
				setLoadError('');
			} catch (err) {
				setLoadState('error');
				setLoadError(errMsg(err));
			}
		},
		[registryUrl, registryToken, t]
	);

	useEffect(() => {
		void refresh(false);
	}, [refresh]);
	useEffect(() => {
		if (!autoRefresh) return;
		const id = window.setInterval(() => void refresh(true), 5000);
		return () => window.clearInterval(id);
	}, [autoRefresh, refresh]);

	const siteOptions = useMemo(() => [...new Set(agents.map(a => a.site))].sort(), [agents]);

	const filtered = useMemo(() => {
		const q = search.trim().toLowerCase();
		return agents.filter(a => {
			if (statusFilter && a.status !== statusFilter) return false;
			if (siteFilter && a.site !== siteFilter) return false;
			if (q && !`${a.id} ${a.name}`.toLowerCase().includes(q)) return false;
			return true;
		});
	}, [agents, statusFilter, siteFilter, search]);

	const counts = useMemo(() => {
		const m: Record<string, number> = {};
		for (const a of agents) m[a.status] = (m[a.status] ?? 0) + 1;
		return m;
	}, [agents]);

	const detailAgent = useMemo(
		() => agents.find(a => a.id === detailAgentId) ?? null,
		[agents, detailAgentId]
	);

	const runAction = useCallback(
		async (id: string, fn: () => Promise<FleetAgent>) => {
			if (!registryToken.trim()) {
				setActionError(
					t(
						'fleet.agentsPage.tokenNeeded',
						'Write operations need the Registry Token (set it in the connection panel).'
					)
				);
				return;
			}
			setActionError('');
			try {
				await fn();
				await refresh(true);
			} catch (err) {
				setActionError(`${id}: ${errMsg(err)}`);
			}
		},
		[registryToken, refresh, t]
	);

	const submitAdd = async () => {
		setAddError('');
		const base = registryUrl.trim();
		if (!base) {
			setAddError(t('fleet.registry.urlEmpty', 'Set the registry URL first.'));
			return;
		}
		if (!registryToken.trim()) {
			setAddError(
				t(
					'fleet.agentsPage.tokenNeeded',
					'Write operations need the Registry Token (set it in the connection panel).'
				)
			);
			return;
		}
		const id = addForm.id.trim();
		if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(id)) {
			setAddError(
				t('fleet.agentsPage.add.idInvalid', 'ID must be lowercase alphanumeric/dash (1-63 chars).')
			);
			return;
		}
		const endpoint = addForm.endpoint.trim();
		if (!endpoint.includes(':')) {
			setAddError(t('fleet.agentsPage.add.endpointInvalid', 'Endpoint must be host:port.'));
			return;
		}
		setAdding(true);
		try {
			await addStaticAgent(base, registryToken.trim(), {
				id,
				name: addForm.name.trim() || undefined,
				site: addForm.site.trim() || undefined,
				endpoint,
				capabilities: addForm.caps
					.split(',')
					.map(s => s.trim())
					.filter(Boolean)
			});
			setAddOpen(false);
			setAddForm({ id: '', name: '', site: '', endpoint: '', caps: '' });
			await refresh(true);
		} catch (err) {
			setAddError(errMsg(err));
		} finally {
			setAdding(false);
		}
	};

	// generated runner config for the onboarding guide (embeds the connection
	// settings already entered on this page)
	const guideConfig = useMemo(() => {
		const g = guideForm;
		const id = g.id.trim() || 'runner-<site>-01';
		const site = g.site.trim() || '<site>';
		return JSON.stringify(
			{
				id,
				name: `${id} @ ${site}`,
				site,
				listenAddr: '0.0.0.0:9100',
				advertiseEndpoint: g.endpoint.trim() || '<host-reachable-from-gateway>:9100',
				registry: {
					url: registryUrl.trim() || '<registry-url>',
					token: registryToken.trim() || '<registry-token>',
					intervalSeconds: 10
				},
				maxConcurrentTasks: 2,
				taskTimeoutSeconds: 1800,
				adapters: [guideAdapter(g)]
			},
			null,
			2
		);
	}, [guideForm, registryUrl, registryToken]);

	const guideCommands = [
		'# Target machine (macOS/Linux):',
		'# 1) runner binary — build from repo (Go 1.21+):',
		'#      cd agentgateway/runner && go build -o ~/agw-fleet/bin/runner .',
		'#    or copy from an existing machine:',
		'#      scp <existing-machine>:~/agw-fleet-local/bin/runner ~/agw-fleet/bin/runner',
		'mkdir -p ~/agw-fleet/bin ~/agw-fleet/logs && cd ~/agw-fleet',
		'# 2) save the generated config above as runner-config.json, then start:',
		'nohup ./bin/runner -config runner-config.json >> logs/runner.log 2>&1 &',
		'# 3) verify: back on this page hit Refresh — online within ~10s',
		'#    (for production, wrap it in launchd/systemd so it survives reboots)'
	].join('\n');

	return (
		<div className="page-stack">
			<PageHeader
				title={t('fleet.agentsPage.title', 'Agent Management')}
				description={t(
					'fleet.agentsPage.description',
					'Inspect and manage every connected agent: runners and static external A2A services — status, site, load, health, gateway routes; add/pause/resume/deregister and generate runner onboarding commands.'
				)}
				actions={
					<Space>
						<Button
							type="primary"
							icon={<Plus size={14} />}
							onClick={() => {
								setAddError('');
								setAddOpen(true);
							}}
						>
							{t('fleet.agentsPage.add.button', 'Add agent')}
						</Button>
						<Button icon={<Plug size={14} />} onClick={() => setGuideOpen(true)}>
							{t('fleet.agentsPage.guide.button', 'Onboard machine')}
						</Button>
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

			<Panel>
				<Space wrap size={8} style={{ marginBottom: 10 }}>
					{STATUS_ORDER.map(st => (
						<Tag key={st} color={AGENT_STATUS_COLOR[st]} style={{ marginInlineEnd: 0 }}>
							{t(`fleet.status.${st}`, st)} · {counts[st] ?? 0}
						</Tag>
					))}
					<span style={mutedStyle}>
						{t('fleet.agentsPage.total', 'Total {n}', { n: agents.length })}
					</span>
				</Space>

				<Space wrap size={8} style={{ marginBottom: 10 }}>
					<Select
						size="small"
						style={{ minWidth: 120 }}
						value={statusFilter || undefined}
						placeholder={t('fleet.agentsPage.col.status', 'Status')}
						allowClear
						options={STATUS_ORDER.map(st => ({ value: st, label: t(`fleet.status.${st}`, st) }))}
						onChange={v => setStatusFilter(v ?? '')}
					/>
					<Select
						size="small"
						style={{ minWidth: 130 }}
						value={siteFilter || undefined}
						placeholder={t('fleet.filter.site', 'Site')}
						allowClear
						options={siteOptions.map(s => ({ value: s, label: s }))}
						onChange={v => setSiteFilter(v ?? '')}
					/>
					<Input
						size="small"
						style={{ minWidth: 180 }}
						value={search}
						placeholder={t('fleet.agentsPage.search', 'Search id / name')}
						allowClear
						onChange={e => setSearch(e.target.value)}
					/>
				</Space>

				{actionError ? <StatusBanner state="warn" title={actionError} /> : null}

				{agents.length === 0 && loadState !== 'loading' ? (
					<EmptyState
						title={t('fleet.agents.empty', 'No agents')}
						description={t(
							'fleet.agents.emptyHint',
							'Check the registry URL and that site runners are up and registered.'
						)}
					/>
				) : (
					<Table<FleetAgent>
						rowKey="id"
						dataSource={filtered}
						tableLayout="fixed"
						size="middle"
						scroll={{ x: 1080 }}
						pagination={false}
						columns={[
							{
								title: t('fleet.agentsPage.col.agent', 'Agent'),
								key: 'agent',
								width: '16%',
								render: (_, a) => (
									<div>
										<div style={{ fontWeight: 600 }}>{a.name || a.id}</div>
										<div style={{ ...mutedStyle, fontFamily: 'monospace' }}>
											{a.id}
											{a.static ? (
												<Tag color="blue" style={{ fontSize: 10, marginInlineStart: 4 }}>
													{t('fleet.agentsPage.staticTag', 'static')}
												</Tag>
											) : null}
										</div>
									</div>
								)
							},
							{
								title: t('fleet.filter.site', 'Site'),
								key: 'site',
								width: '9%',
								render: (_, a) => a.site
							},
							{
								title: t('fleet.agentsPage.col.status', 'Status'),
								key: 'status',
								width: '9%',
								render: (_, a) => (
									<Tag
										color={AGENT_STATUS_COLOR[a.status] ?? 'default'}
										style={{ marginInlineEnd: 0 }}
									>
										{t(`fleet.status.${a.status}`, a.status)}
									</Tag>
								)
							},
							{
								title: t('fleet.agent.load', 'Load'),
								key: 'load',
								width: '7%',
								render: (_, a) => (a.static ? '—' : `${a.busyTasks}/${a.capacity}`)
							},
							{
								title: t('fleet.agentsPage.col.capabilities', 'Capabilities'),
								key: 'capabilities',
								width: '14%',
								render: (_, a) => (
									<Space size={[4, 4]} wrap>
										{a.capabilities.map(c => (
											<Tag key={c} style={{ fontSize: 11, marginInlineEnd: 0 }}>
												{c}
											</Tag>
										))}
									</Space>
								)
							},
							{
								title: t('fleet.agentsPage.col.health', 'Health'),
								key: 'health',
								width: '13%',
								render: (_, a) => (
									<div style={mutedStyle}>
										{a.static ? (
											<div>
												{a.reachable === undefined
													? t('fleet.agentsPage.probe.pending', 'probe: pending')
													: a.reachable
														? t('fleet.agentsPage.probe.ok', 'probe: ok')
														: t('fleet.agentsPage.probe.fail', 'probe: unreachable')}
												{a.probedAt ? ` · ${timeAgo(a.probedAt, now)}` : ''}
											</div>
										) : (
											<>
												<div>
													{t('fleet.agent.heartbeat', 'Heartbeat')} {timeAgo(a.lastHeartbeat, now)}
												</div>
												{a.status !== 'offline' ? (
													<div>
														{t('fleet.agentsPage.lease', 'Lease')} {leaseLabel(a.leaseExpires, now)}
													</div>
												) : null}
											</>
										)}
									</div>
								)
							},
							{
								title: t('fleet.agentsPage.col.route', 'Gateway route'),
								key: 'route',
								width: '18%',
								render: (_, a) => (
									<Space size={4}>
										<code style={{ fontSize: 11 }}>{a.routePath}</code>
										{a.a2aUrl ? <CopyButton value={a.a2aUrl} layout="icon" /> : null}
									</Space>
								)
							},
							{
								title: t('fleet.agentsPage.col.actions', 'Actions'),
								key: 'actions',
								width: '20%',
								render: (_, a) => (
									<Space size={4} wrap>
										<Button size="small" onClick={() => setDetailAgentId(a.id)}>
											{t('fleet.agentsPage.action.details', 'Details')}
										</Button>
										{a.status === 'online' || a.status === 'draining' ? (
											<Popconfirm
												title={t('fleet.agentsPage.pauseConfirm', 'Pause this agent?')}
												description={
													a.static
														? t(
																'fleet.agentsPage.pauseConfirmHintStatic',
																'It leaves discovery and its gateway route is removed; resume brings it back any time.'
															)
														: t(
																'fleet.agentsPage.pauseConfirmHint',
																'It leaves discovery and its gateway route is removed; the runner keeps heartbeating and one click brings it back.'
															)
												}
												okText={t('fleet.agentsPage.action.pause', 'Pause')}
												cancelText={t('fleet.agentsPage.action.cancel', 'Cancel')}
												onConfirm={() =>
													void runAction(a.id, () =>
														pauseAgent(registryUrl.trim(), registryToken, a.id)
													)
												}
											>
												<Button size="small" icon={<Pause size={12} />}>
													{t('fleet.agentsPage.action.pause', 'Pause')}
												</Button>
											</Popconfirm>
										) : null}
										{a.status === 'paused' ? (
											<Popconfirm
												title={t('fleet.agentsPage.resumeConfirm', 'Resume this agent?')}
												description={t(
													'fleet.agentsPage.resumeConfirmHint',
													'It rejoins discovery and its gateway route is re-pushed.'
												)}
												okText={t('fleet.agentsPage.action.resume', 'Resume')}
												cancelText={t('fleet.agentsPage.action.cancel', 'Cancel')}
												onConfirm={() =>
													void runAction(a.id, () =>
														resumeAgent(registryUrl.trim(), registryToken, a.id)
													)
												}
											>
												<Button size="small" icon={<Play size={12} />}>
													{t('fleet.agentsPage.action.resume', 'Resume')}
												</Button>
											</Popconfirm>
										) : null}
										<Popconfirm
											title={t('fleet.agentsPage.deregisterConfirm', 'Deregister this agent?')}
											description={
												a.static
													? t(
															'fleet.agentsPage.deregisterConfirmHintStatic',
															'The route is removed immediately and the entry drops out of discovery; re-add it here if needed.'
														)
													: t(
															'fleet.agentsPage.deregisterConfirmHint',
															'The route is removed immediately. A live runner re-registers within ~10s — only use this to clean up stopped runners.'
														)
											}
											okText={t('fleet.agentsPage.action.deregister', 'Deregister')}
											cancelText={t('fleet.agentsPage.action.cancel', 'Cancel')}
											onConfirm={() =>
												void runAction(a.id, () =>
													deregisterAgent(registryUrl.trim(), registryToken, a.id)
												)
											}
										>
											<Button size="small" danger icon={<Trash2 size={12} />}>
												{t('fleet.agentsPage.action.deregister', 'Deregister')}
											</Button>
										</Popconfirm>
									</Space>
								)
							}
						]}
					/>
				)}
			</Panel>

			<Drawer
				title={detailAgent ? detailAgent.name || detailAgent.id : ''}
				open={detailAgent !== null}
				onClose={() => setDetailAgentId('')}
				width={520}
			>
				{detailAgent ? (
					<Space direction="vertical" size={12} style={{ width: '100%' }}>
						<Descriptions
							size="small"
							column={1}
							bordered
							items={[
								{ key: 'id', label: 'ID', children: <code>{detailAgent.id}</code> },
								{
									key: 'name',
									label: t('fleet.agentsPage.detail.name', 'Name'),
									children: detailAgent.name || '-'
								},
								{ key: 'site', label: t('fleet.filter.site', 'Site'), children: detailAgent.site },
								{
									key: 'endpoint',
									label: 'Endpoint',
									children: <code>{detailAgent.endpoint}</code>
								},
								{
									key: 'status',
									label: t('fleet.agentsPage.col.status', 'Status'),
									children: (
										<Space size={4}>
											<Tag
												color={AGENT_STATUS_COLOR[detailAgent.status] ?? 'default'}
												style={{ marginInlineEnd: 0 }}
											>
												{t(`fleet.status.${detailAgent.status}`, detailAgent.status)}
											</Tag>
											{detailAgent.static ? (
												<Tag color="blue" style={{ marginInlineEnd: 0 }}>
													{t('fleet.agentsPage.staticTag', 'static')}
												</Tag>
											) : null}
										</Space>
									)
								},
								{
									key: 'load',
									label: t('fleet.agent.load', 'Load'),
									children: `${detailAgent.busyTasks}/${detailAgent.capacity}`
								},
								{
									key: 'capabilities',
									label: t('fleet.agentsPage.col.capabilities', 'Capabilities'),
									children: (
										<Space size={[4, 4]} wrap>
											{detailAgent.capabilities.map(c => (
												<Tag key={c} style={{ fontSize: 11, marginInlineEnd: 0 }}>
													{c}
												</Tag>
											))}
										</Space>
									)
								},
								{
									key: 'route',
									label: t('fleet.agentsPage.col.route', 'Gateway route'),
									children: <code>{detailAgent.routePath}</code>
								},
								{
									key: 'a2a',
									label: 'A2A URL',
									children: detailAgent.a2aUrl ? (
										<Space size={4}>
											<code style={{ wordBreak: 'break-all' }}>{detailAgent.a2aUrl}</code>
											<CopyButton value={detailAgent.a2aUrl} layout="icon" />
										</Space>
									) : (
										<span style={mutedStyle}>
											{t('fleet.agentsPage.detail.noEntry', '(site has no GATEWAY_ENTRY_URLS)')}
										</span>
									)
								},
								{
									key: 'registeredAt',
									label: t('fleet.agentsPage.detail.registeredAt', 'Registered'),
									children: formatTime(detailAgent.registeredAt)
								},
								{
									key: 'heartbeat',
									label: t('fleet.agent.heartbeat', 'Heartbeat'),
									children: detailAgent.static
										? '-'
										: `${timeAgo(detailAgent.lastHeartbeat, now)} (${formatTime(detailAgent.lastHeartbeat)})`
								},
								{
									key: 'lease',
									label: t('fleet.agentsPage.lease', 'Lease'),
									children:
										detailAgent.static || detailAgent.status === 'offline'
											? '-'
											: `${leaseLabel(detailAgent.leaseExpires, now)} (${formatTime(detailAgent.leaseExpires)})`
								},
								{
									key: 'probe',
									label: t('fleet.agentsPage.probe.label', 'Card probe'),
									children: detailAgent.static
										? detailAgent.reachable === undefined
											? t('fleet.agentsPage.probe.pending', 'probe: pending')
											: detailAgent.reachable
												? t('fleet.agentsPage.probe.ok', 'probe: ok')
												: t('fleet.agentsPage.probe.fail', 'probe: unreachable')
										: '-'
								},
								{
									key: 'drainedAt',
									label: 'Drained at',
									children: detailAgent.drainedAt ? formatTime(detailAgent.drainedAt) : '-'
								},
								{
									key: 'message',
									label: 'Message',
									children: detailAgent.message || '-'
								}
							]}
						/>
						{detailAgent.status === 'online' && detailAgent.a2aUrl ? (
							<Button type="primary" onClick={() => navigate({ to: '/fleet' })}>
								{t('fleet.agentsPage.detail.goPlayground', 'Dispatch in the playground')}
							</Button>
						) : null}
						<details>
							<summary style={{ cursor: 'pointer', ...mutedStyle }}>
								{t('fleet.rawJson', 'Raw JSON')}
							</summary>
							<JsonBlock value={detailAgent} />
						</details>
					</Space>
				) : null}
			</Drawer>
			<Modal
				title={t('fleet.agentsPage.add.title', 'Add static agent')}
				open={addOpen}
				onCancel={() => setAddOpen(false)}
				onOk={() => void submitAdd()}
				okText={t('fleet.agentsPage.add.submit', 'Register')}
				cancelText={t('fleet.agentsPage.action.cancel', 'Cancel')}
				confirmLoading={adding}
			>
				<p style={{ ...mutedStyle, marginBottom: 12 }}>
					{t(
						'fleet.agentsPage.add.desc',
						'Register an externally running A2A service (no runner process). Static agents are lease-exempt: they stay online until paused or deregistered; the registry periodically probes their agent card as a liveness hint. For CLI-agent machines use "Onboard machine" instead.'
					)}
				</p>
				<Space direction="vertical" size={10} style={{ width: '100%' }}>
					<Field label="ID">
						{(id: string) => (
							<Input
								id={id}
								value={addForm.id}
								placeholder={t('fleet.agentsPage.add.idPlaceholder', 'e.g. dsh-prod-01')}
								onChange={e => setAddForm(f => ({ ...f, id: e.target.value }))}
							/>
						)}
					</Field>
					<Field label={t('fleet.agentsPage.detail.name', 'Name')}>
						{(id: string) => (
							<Input
								id={id}
								value={addForm.name}
								placeholder="e.g. DSH production"
								onChange={e => setAddForm(f => ({ ...f, name: e.target.value }))}
							/>
						)}
					</Field>
					<Field label={t('fleet.filter.site', 'Site')}>
						{(id: string) => (
							<Input
								id={id}
								value={addForm.site}
								placeholder="e.g. site-ext"
								onChange={e => setAddForm(f => ({ ...f, site: e.target.value }))}
							/>
						)}
					</Field>
					<Field label="Endpoint (host:port)">
						{(id: string) => (
							<Input
								id={id}
								value={addForm.endpoint}
								placeholder={t(
									'fleet.agentsPage.add.endpointHint',
									'host:port reachable from the gateway, e.g. 192.168.0.20:8080'
								)}
								onChange={e => setAddForm(f => ({ ...f, endpoint: e.target.value }))}
							/>
						)}
					</Field>
					<Field label={t('fleet.agentsPage.col.capabilities', 'Capabilities')}>
						{(id: string) => (
							<Input
								id={id}
								value={addForm.caps}
								placeholder={t(
									'fleet.agentsPage.add.capsPlaceholder',
									'comma-separated skill names, e.g. coding,dsh'
								)}
								onChange={e => setAddForm(f => ({ ...f, caps: e.target.value }))}
							/>
						)}
					</Field>
					{addError ? <StatusBanner state="bad" title={addError} /> : null}
				</Space>
			</Modal>
			<Modal
				title={t('fleet.agentsPage.guide.title', 'Onboard a new runner machine')}
				open={guideOpen}
				onCancel={() => setGuideOpen(false)}
				footer={
					<Button onClick={() => setGuideOpen(false)}>
						{t('fleet.agentsPage.action.close', 'Close')}
					</Button>
				}
				width={640}
			>
				<p style={{ ...mutedStyle, marginBottom: 12 }}>
					{t(
						'fleet.agentsPage.guide.desc',
						'Generate the runner config and start command for the target machine. A runner self-registers with a heartbeat lease once started — no manual registration needed here.'
					)}
				</p>
				<Space wrap size={10} style={{ marginBottom: 12 }}>
					<Input
						style={{ width: 170 }}
						value={guideForm.id}
						placeholder={t('fleet.agentsPage.add.idPlaceholder', 'e.g. dsh-prod-01')}
						onChange={e => setGuideForm(f => ({ ...f, id: e.target.value }))}
					/>
					<Input
						style={{ width: 120 }}
						value={guideForm.site}
						placeholder={t('fleet.filter.site', 'Site')}
						onChange={e => setGuideForm(f => ({ ...f, site: e.target.value }))}
					/>
					<Input
						style={{ width: 210 }}
						value={guideForm.endpoint}
						placeholder={t(
							'fleet.agentsPage.add.endpointHint',
							'host:port reachable from the gateway, e.g. 192.168.0.20:8080'
						)}
						onChange={e => setGuideForm(f => ({ ...f, endpoint: e.target.value }))}
					/>
					<Select
						style={{ width: 180 }}
						value={guideForm.adapter}
						options={['claude', 'codex', 'command', 'mock'].map(v => ({
							value: v,
							label: t(`fleet.agentsPage.guide.adapter.${v}`, v)
						}))}
						onChange={v => setGuideForm(f => ({ ...f, adapter: v }))}
					/>
					{guideForm.adapter === 'command' ? (
						<Input
							style={{ width: 170 }}
							value={guideForm.command}
							placeholder={t('fleet.agentsPage.guide.command', 'command program, e.g. dsh')}
							onChange={e => setGuideForm(f => ({ ...f, command: e.target.value }))}
						/>
					) : null}
				</Space>
				<div
					style={{
						display: 'flex',
						justifyContent: 'space-between',
						alignItems: 'center',
						marginBottom: 4
					}}
				>
					<span style={{ ...mutedStyle, fontWeight: 600 }}>
						{t('fleet.agentsPage.guide.config', 'runner-config.json (save on the target machine)')}
					</span>
					<CopyButton value={guideConfig} />
				</div>
				<pre className="json-block" style={{ maxHeight: 240, overflow: 'auto', margin: 0 }}>
					{guideConfig}
				</pre>
				<div
					style={{
						display: 'flex',
						justifyContent: 'space-between',
						alignItems: 'center',
						margin: '12px 0 4px'
					}}
				>
					<span style={{ ...mutedStyle, fontWeight: 600 }}>
						{t('fleet.agentsPage.guide.commands', 'Start command (run on the target machine)')}
					</span>
					<CopyButton value={guideCommands} />
				</div>
				<pre
					className="json-block"
					style={{ maxHeight: 160, overflow: 'auto', margin: 0, whiteSpace: 'pre-wrap' }}
				>
					{guideCommands}
				</pre>
				<p style={{ ...mutedStyle, marginTop: 12, marginBottom: 0 }}>
					{t(
						'fleet.agentsPage.guide.hint',
						'Notes: endpoint must be reachable from the gateway; the config embeds the token from the connection panel; wrap it in launchd/systemd for production.'
					)}
				</p>
			</Modal>
		</div>
	);
}
