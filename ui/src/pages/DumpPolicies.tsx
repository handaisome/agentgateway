import { Button, Table, Tag } from 'antd';
import { Eye, ShieldCheck } from 'lucide-react';

import {
	Drawer,
	EmptyState,
	PageHeader,
	Panel,
	StatusBanner,
	Tooltip,
	YamlBlock
} from '@/components/Primitives';
import { useStickyQueryParam } from '@/drawerRouteState';
import { useConfigDumpMode } from '@/hooks';
import { useI18n } from '@/i18n';
import { ReadonlyModeBanner } from '@/pages/traffic/TrafficConfigDumpPanel';

/** The `t` function from `useI18n`, so module-level label helpers stay pure. */
type Translate = (key: string, fallback: string, vars?: Record<string, string | number>) => string;

type TargetedPolicy = {
	key: string;
	name?: { kind?: string; namespace?: string; name?: string } | null;
	target?: unknown;
	policy?: unknown;
	inheritance?: unknown;
	[key: string]: unknown;
};

export function DumpPoliciesPage() {
	const { t } = useI18n();
	const mode = useConfigDumpMode();
	const [selectedKey, setSelectedKey] = useStickyQueryParam('policy');
	const dumpMode = mode.data?.mode === 'dump';
	const policies = (mode.data?.dump?.policies ?? []).filter(isTargetedPolicy);
	const selectedPolicy = policies.find(policy => policy.key === selectedKey);

	return (
		<div className="page-stack">
			<PageHeader
				title={t('dumpPolicies.page.title', 'Policies')}
				description={t(
					'dumpPolicies.page.description',
					'Read-only top-level policies from the active gateway dump.'
				)}
			/>
			<ReadonlyModeBanner />

			<Panel>
				{mode.isLoading ? (
					<StatusBanner
						state="loading"
						title={t('dumpPolicies.page.loading', 'Loading runtime policies')}
					/>
				) : mode.error ? (
					<StatusBanner
						state="bad"
						title={t('dumpPolicies.page.dumpUnavailable', 'Config dump unavailable')}
					>
						{mode.error.message}
					</StatusBanner>
				) : !dumpMode ? (
					<StatusBanner
						state="warn"
						title={t('dumpPolicies.page.unavailable.title', 'Readonly policies unavailable')}
					>
						{t(
							'dumpPolicies.page.unavailable.body',
							'Top-level runtime policies are only available when the gateway is running from XDS config.'
						)}
					</StatusBanner>
				) : !policies.length ? (
					<EmptyState
						title={t('dumpPolicies.page.empty.title', 'No top-level policies')}
						description={t(
							'dumpPolicies.page.empty.description',
							'No top-level policies are present in the active gateway dump.'
						)}
					/>
				) : (
					<Table<TargetedPolicy>
						rowKey="key"
						scroll={{ x: 860 }}
						locale={{ emptyText: t('dumpPolicies.page.empty.title', 'No top-level policies') }}
						dataSource={policies}
						pagination={false}
						columns={[
							{
								title: t('dumpPolicies.table.column.name', 'Name'),
								key: 'name',
								render: (_, policy) => (
									<div className="resource-name-cell">
										<strong>{policyName(policy)}</strong>
										<small>
											{policy.name?.kind ?? t('dumpPolicies.table.policyKind', 'Policy')}
										</small>
									</div>
								)
							},
							{
								title: t('dumpPolicies.table.column.target', 'Target'),
								key: 'target',
								render: (_, policy) => policyTargetLabel(t, policy.target)
							},
							{
								title: t('dumpPolicies.table.column.type', 'Type'),
								key: 'type',
								render: (_, policy) => <Tag>{policyTypeLabel(t, policy.policy)}</Tag>
							},
							{
								title: t('dumpPolicies.table.column.inheritance', 'Inheritance'),
								key: 'inheritance',
								render: (_, policy) => policyInheritanceLabel(t, policy.inheritance)
							},
							{
								key: 'actions',
								onHeaderCell: () => ({
									'aria-label': t('dumpPolicies.table.column.actions', 'Actions')
								}),
								align: 'right',
								render: (_, policy) => (
									<Tooltip content={t('dumpPolicies.table.viewPolicy', 'View policy')}>
										<Button
											aria-label={t('dumpPolicies.table.viewPolicyName', 'View {name}', {
												name: policyName(policy)
											})}
											icon={<Eye size={16} />}
											onClick={() => setSelectedKey(policy.key)}
										/>
									</Tooltip>
								)
							}
						]}
					/>
				)}
			</Panel>

			{selectedPolicy ? (
				<Drawer
					title={policyName(selectedPolicy)}
					headerActions={
						<Tag icon={<ShieldCheck size={14} />}>{policyTypeLabel(t, selectedPolicy.policy)}</Tag>
					}
					onClose={() => setSelectedKey(null)}
				>
					<div className="drawer-summary-list">
						<div>
							<span>{t('dumpPolicies.drawer.target', 'Target')}</span>
							<strong>{policyTargetLabel(t, selectedPolicy.target)}</strong>
						</div>
						<div>
							<span>{t('dumpPolicies.drawer.type', 'Type')}</span>
							<strong>{policyTypeLabel(t, selectedPolicy.policy)}</strong>
						</div>
					</div>
					<FieldLabel>{t('dumpPolicies.drawer.policyYaml', 'Policy YAML')}</FieldLabel>
					<YamlBlock value={selectedPolicy} />
				</Drawer>
			) : null}
		</div>
	);
}

function FieldLabel(props: { children: string }) {
	return <h4 className="field-label">{props.children}</h4>;
}

function policyName(policy: TargetedPolicy) {
	return policy.name ? `${policy.name.namespace}/${policy.name.name}` : policy.key;
}

function policyInheritanceLabel(t: Translate, value: unknown) {
	return typeof value === 'string' && value
		? value
		: t('dumpPolicies.inheritance.default', 'default');
}

function policyTypeLabel(t: Translate, policy: unknown) {
	if (!policy || typeof policy !== 'object') return t('dumpPolicies.policyKind.fallback', 'policy');
	const record = policy as Record<string, unknown>;
	const outer = firstPolicyKey(record);
	const inner = outer ? record[outer] : null;
	if (inner && typeof inner === 'object') {
		const child = firstPolicyKey(inner as Record<string, unknown>);
		return child ?? outer;
	}
	return outer ?? t('dumpPolicies.policyKind.fallback', 'policy');
}

function firstPolicyKey(record: Record<string, unknown>) {
	return Object.keys(record).find(key => !policyMetadataKeys.has(key));
}

const policyMetadataKeys = new Set(['phase', 'inheritance']);

function isTargetedPolicy(value: unknown): value is TargetedPolicy {
	return Boolean(
		value && typeof value === 'object' && typeof (value as { key?: unknown }).key === 'string'
	);
}

function policyTargetLabel(t: Translate, target: unknown) {
	if (!target || typeof target !== 'object')
		return t('dumpPolicies.target.unknown', 'unknown target');
	const record = target as Record<string, unknown>;
	if ('gateway' in record) return gatewayTargetLabel(t, record.gateway);
	if ('route' in record) return routeTargetLabel(t, record.route);
	if ('backend' in record) return backendTargetLabel(t, record.backend);
	if ('listenerSet' in record) return listenerSetTargetLabel(t, record.listenerSet);
	return t('dumpPolicies.target.fallback', 'target');
}

function gatewayTargetLabel(t: Translate, value: unknown) {
	const gateway = value as {
		gatewayName?: string;
		gatewayNamespace?: string;
		listenerName?: string | null;
	} | null;
	if (!gateway) return t('dumpPolicies.target.gatewayKind', 'Gateway');
	const listener = gateway.listenerName ? ` · ${gateway.listenerName}` : '';
	return t('dumpPolicies.target.gateway', 'Gateway {namespace}/{name}{listener}', {
		namespace: gateway.gatewayNamespace ?? 'default',
		name: gateway.gatewayName ?? 'gateway',
		listener
	});
}

function routeTargetLabel(t: Translate, value: unknown) {
	const route = value as {
		namespace?: string;
		name?: string;
		ruleName?: string | null;
		kind?: string | null;
	} | null;
	if (!route) return t('dumpPolicies.target.routeKind', 'Route');
	const rule = route.ruleName ? ` · ${route.ruleName}` : '';
	return t('dumpPolicies.target.route', '{kind} {namespace}/{name}{rule}', {
		kind: route.kind ?? t('dumpPolicies.target.routeKind', 'Route'),
		namespace: route.namespace ?? 'default',
		name: route.name ?? 'route',
		rule
	});
}

function backendTargetLabel(t: Translate, value: unknown) {
	if (typeof value === 'string')
		return t('dumpPolicies.target.backendName', 'Backend {name}', { name: value });
	if (!value || typeof value !== 'object') return t('dumpPolicies.target.backendKind', 'Backend');
	const backend = value as Record<string, unknown>;
	if ('backend' in backend) {
		const named = backend.backend as {
			namespace?: string;
			name?: string;
			section?: string | null;
		} | null;
		const section = named?.section ? ` · ${named.section}` : '';
		return t('dumpPolicies.target.backend', 'Backend {namespace}/{name}{section}', {
			namespace: named?.namespace ?? 'default',
			name: named?.name ?? 'backend',
			section
		});
	}
	if ('service' in backend) {
		const service = backend.service as {
			namespace?: string;
			hostname?: string;
			port?: number | null;
		} | null;
		return t('dumpPolicies.target.service', 'Service {namespace}/{hostname}{port}', {
			namespace: service?.namespace ?? 'default',
			hostname: service?.hostname ?? 'service',
			port: service?.port ? `:${service.port}` : ''
		});
	}
	return t('dumpPolicies.target.backendKind', 'Backend');
}

function listenerSetTargetLabel(t: Translate, value: unknown) {
	const listenerSet = value as {
		namespace?: string;
		name?: string;
		section?: string | null;
	} | null;
	if (!listenerSet) return t('dumpPolicies.target.listenerSetKind', 'ListenerSet');
	const section = listenerSet.section ? ` · ${listenerSet.section}` : '';
	return t('dumpPolicies.target.listenerSet', 'ListenerSet {namespace}/{name}{section}', {
		namespace: listenerSet.namespace ?? 'default',
		name: listenerSet.name ?? 'listener-set',
		section
	});
}
