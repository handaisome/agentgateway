import { useNavigate } from '@tanstack/react-router';
import {
	Button,
	Descriptions,
	Drawer,
	Input,
	Popconfirm,
	Select,
	Space,
	Switch,
	Table,
	Tag
} from 'antd';
import { Pause, Play, RefreshCw, Trash2 } from 'lucide-react';
import { type CSSProperties, useCallback, useEffect, useMemo, useState } from 'react';

import {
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

function timeAgo(iso: string, nowMs: number) {
	const ts = Date.parse(iso);
	return Number.isNaN(ts) ? '-' : `${Math.max(0, Math.round((nowMs - ts) / 1000))}s`;
}

function leaseLabel(iso: string, nowMs: number) {
	const ts = Date.parse(iso);
	if (Number.isNaN(ts)) return '-';
	const sec = Math.round((ts - nowMs) / 1000);
	return sec > 0 ? `${sec}s` : 'expired';
}

function formatTime(iso: string) {
	const ts = Date.parse(iso);
	return Number.isNaN(ts) ? '-' : new Date(ts).toLocaleString();
}

const mutedStyle: CSSProperties = { opacity: 0.65, fontSize: 12 };

/** 已接入 Agent 的展示与管理页：全量清单（含离线/暂停）、健康度、网关路由，
 * 以及暂停/恢复/注销操作。连接设置与演练场共用同一组 localStorage key。 */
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

	return (
		<div className="page-stack">
			<PageHeader
				title={t('fleet.agentsPage.title', 'Agent Management')}
				description={t(
					'fleet.agentsPage.description',
					'Inspect and manage every registered agent-runner: status, site, load, health and gateway routes. Pause/resume agents or deregister stopped ones.'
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
										<div style={{ ...mutedStyle, fontFamily: 'monospace' }}>{a.id}</div>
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
								render: (_, a) => `${a.busyTasks}/${a.capacity}`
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
										<div>
											{t('fleet.agent.heartbeat', 'Heartbeat')} {timeAgo(a.lastHeartbeat, now)}
										</div>
										{a.status !== 'offline' ? (
											<div>
												{t('fleet.agentsPage.lease', 'Lease')} {leaseLabel(a.leaseExpires, now)}
											</div>
										) : null}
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
												description={t(
													'fleet.agentsPage.pauseConfirmHint',
													'It leaves discovery and its gateway route is removed; the runner keeps heartbeating and one click brings it back.'
												)}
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
											description={t(
												'fleet.agentsPage.deregisterConfirmHint',
												'The route is removed immediately. A live runner re-registers within ~10s — only use this to clean up stopped runners.'
											)}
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
										<Tag color={AGENT_STATUS_COLOR[detailAgent.status] ?? 'default'}>
											{t(`fleet.status.${detailAgent.status}`, detailAgent.status)}
										</Tag>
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
									children: `${timeAgo(detailAgent.lastHeartbeat, now)} (${formatTime(detailAgent.lastHeartbeat)})`
								},
								{
									key: 'lease',
									label: t('fleet.agentsPage.lease', 'Lease'),
									children:
										detailAgent.status === 'offline'
											? '-'
											: `${leaseLabel(detailAgent.leaseExpires, now)} (${formatTime(detailAgent.leaseExpires)})`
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
		</div>
	);
}
