import { useEffect, useMemo, useState } from 'react';

import { ConfigDiffSaveActions } from '@/components/ConfigDiffDrawer';
import { ConfirmDialog, Dropdown, Panel, StatusBanner } from '@/components/Primitives';
import type { LocalUIConfig } from '@/gateway-config';
import {
	runtimeConfigError,
	useConfigResourcesByKind,
	useRawGatewayConfig,
	useRuntimeInfo,
	useUpdateConfig
} from '@/hooks';
import type { I18nValue } from '@/i18n';
import { useI18n } from '@/i18n';
import { PolicyCatalogPage } from '@/pages/Policies';
import type { PolicyKey } from '@/policies/types';
import { trafficGatewayMap } from '@/traffic';
import type { GatewayConfig, TrafficGateway } from '@/types';

const noneGateway = '__none__';

// `titleKey` keeps the constant declarative; the English `title` is the fallback.
const uiPolicySections: Array<{ title: string; titleKey: string; keys: PolicyKey[] }> = [
	{
		title: 'UI access policies',
		titleKey: 'settings.ui.accessPoliciesSection',
		keys: [
			'oidc',
			'jwtAuth',
			'authorization',
			'extAuthz',
			'basicAuth',
			'apiKey',
			'csrf',
			'cors'
		] as PolicyKey[]
	}
];

export function UiSettingsPage() {
	const { t } = useI18n();
	const runtime = useRuntimeInfo();
	const rawConfig = useRawGatewayConfig();
	const gatewayQuery = useConfigResourcesByKind('traffic.gateway');
	const gateways = useMemo(
		() => trafficGatewayMap(gatewayQuery.data?.resources),
		[gatewayQuery.data]
	);
	// Only the file sets `ui.gateways`; a `ui` section and a `default` gateway may also come from the
	// database.
	const selectedGateway =
		firstGatewayRef(rawConfig.data?.ui?.gateways) ??
		(runtime.data?.config?.ui && gateways.default ? 'default' : undefined);
	return (
		<PolicyCatalogPage
			title={t('settings.ui.title', 'UI')}
			description={t(
				'settings.ui.description',
				'Expose the UI on a traffic gateway and configure policies that protect the UI.'
			)}
			schemaRoot="LocalUIPolicy"
			resourceKind="ui.policy"
			sections={uiPolicySections.map(section => ({
				title: t(section.titleKey, section.title),
				keys: section.keys
			}))}
			yamlDescription={t(
				'settings.ui.yamlDescription',
				'Read-only view of UI policies, including database-backed resources in hybrid mode.'
			)}
			policiesDisabled={!selectedGateway}
			policiesDisabledReason={t(
				'settings.ui.policiesDisabledReason',
				'UI policies require the UI to be exposed on a gateway.'
			)}
			beforePolicies={
				<UiGatewayPanel
					config={rawConfig.data}
					gateways={gateways}
					gatewaysForbidden={gatewayQuery.forbidden}
					selectedGateway={selectedGateway}
					configError={runtimeConfigError(runtime.data)}
				/>
			}
			onSavePolicy={(next, key, value) => {
				next.ui ??= {};
				next.ui.policies ??= {};
				(next.ui.policies as Record<string, unknown>)[key] = value;
			}}
		/>
	);
}

function UiGatewayPanel(props: {
	config: GatewayConfig | undefined;
	gateways: Record<string, TrafficGateway>;
	gatewaysForbidden: boolean;
	selectedGateway: string | undefined;
	configError: Error | null;
}) {
	const { selectedGateway } = props;
	const { t } = useI18n();
	const update = useUpdateConfig();
	const gatewayOptions = useMemo(
		() => gatewayReferenceOptions(props.gateways, t),
		[props.gateways, t]
	);
	const [draftGateway, setDraftGateway] = useState(selectedGateway ?? noneGateway);
	const [confirming, setConfirming] = useState(false);

	useEffect(() => {
		setDraftGateway(selectedGateway ?? noneGateway);
	}, [selectedGateway]);

	function save() {
		setConfirming(false);
		update.mutate(next => {
			applyUiGateway(next);
		});
	}

	function applyUiGateway(next: GatewayConfig) {
		if (draftGateway === noneGateway) {
			delete next.ui;
			return;
		}
		next.ui ??= {};
		if (implicitDefaultUiGateway(next, draftGateway)) {
			delete next.ui.gateways;
		} else {
			next.ui.gateways = draftGateway;
		}
	}

	const dirty = draftGateway !== (selectedGateway ?? noneGateway);

	return (
		<section className="policy-page-section">
			<h3>{t('settings.ui.gatewaySection', 'Gateway')}</h3>
			<Panel className="settings-row">
				<div className="settings-row-label">
					<strong>{t('settings.ui.publicGateway', 'Public gateway')}</strong>
					<p>
						{props.gatewaysForbidden
							? t(
									'settings.ui.publicGatewayForbidden',
									'Gateways are hidden: you do not have access to list traffic gateways.'
								)
							: gatewayOptions.length
								? t(
										'settings.ui.publicGatewayServed',
										'Serve the UI on a traffic gateway in addition to the admin interface.'
									)
								: t(
										'settings.ui.publicGatewayEmpty',
										'Add a traffic gateway to serve the UI outside the admin interface.'
									)}
					</p>
				</div>
				<div className="settings-row-control">
					<Dropdown
						ariaLabel={t('settings.ui.publicGatewayAriaLabel', 'Public UI gateway')}
						value={draftGateway}
						options={[
							{ value: noneGateway, label: t('settings.ui.none', 'None') },
							...gatewayOptions
						]}
						disabled={update.isPending || !gatewayOptions.length || Boolean(props.configError)}
						onChange={setDraftGateway}
					/>
					{dirty ? (
						<div className="button-row">
							<ConfigDiffSaveActions
								config={props.config}
								diffTitle={t('settings.ui.diffTitle', 'UI gateway config diff')}
								saveLabel={t('settings.ui.saveGateway', 'Save UI gateway')}
								saving={update.isPending}
								saveDisabled={!props.config}
								onSave={() => (selectedGateway ? setConfirming(true) : save())}
								applyDiff={applyUiGateway}
							/>
						</div>
					) : null}
				</div>
			</Panel>
			{props.configError ? (
				<StatusBanner
					state="bad"
					title={t('settings.ui.configUnavailable', 'Configuration unavailable')}
				>
					{props.configError.message}
				</StatusBanner>
			) : null}
			{update.isError ? (
				<StatusBanner state="bad" title={t('settings.ui.saveFailed', 'Save failed')}>
					{update.error.message}
				</StatusBanner>
			) : null}
			{confirming ? (
				<ConfirmDialog
					title={t('settings.ui.confirmTitle', 'Change UI gateway?')}
					destructive
					confirmLabel={t('settings.ui.saveGateway', 'Save UI gateway')}
					onCancel={() => setConfirming(false)}
					onConfirm={save}
				>
					<p>
						{t('settings.ui.confirmRemovedPrefix', 'The UI will no longer be served on')}{' '}
						<strong>{selectedGateway}</strong>
						{t(
							'settings.ui.confirmRemovedSuffix',
							'. If you are accessing the UI through that gateway, you will lose access to this page.'
						)}
					</p>
					{draftGateway === noneGateway ? (
						<p>
							{t(
								'settings.ui.confirmAdminOnly',
								'The UI will only be reachable on the admin interface, which listens on localhost by default and may not be reachable when running in a container.'
							)}
						</p>
					) : (
						<p>
							{t('settings.ui.confirmServedPrefix', 'The UI will be served on')}{' '}
							<strong>{draftGateway}</strong>
							{t('settings.ui.confirmServedSuffix', ' instead.')}
						</p>
					)}
				</ConfirmDialog>
			) : null}
		</section>
	);
}

type GatewayOption = { value: string; label: string; description?: string };

function gatewayReferenceOptions(gateways: Record<string, TrafficGateway>, t: I18nValue['t']) {
	return Object.entries(gateways).flatMap<GatewayOption>(([name, gateway]) => {
		const listeners = gateway.listeners ?? [];
		if (!listeners.length) {
			return [
				{
					value: name,
					label: name,
					description: gatewayDescription(gateway, t)
				}
			];
		}
		return [
			{
				value: name,
				label: t('settings.ui.allListeners', '{name} (all listeners)', { name }),
				description: gatewayDescription(gateway, t)
			},
			...listeners.map((listener, index) => {
				const listenerName = listener.name ?? `listener${index}`;
				return {
					value: `${name}/${listenerName}`,
					label: `${name}/${listenerName}`,
					description: listener.hostname || gatewayDescription(gateway, t)
				};
			})
		];
	});
}

function gatewayDescription(gateway: TrafficGateway, t: I18nValue['t']) {
	return gateway.port
		? t('settings.ui.portDescription', 'Port {port}', { port: gateway.port })
		: undefined;
}

function firstGatewayRef(gateways: LocalUIConfig['gateways'] | undefined) {
	if (Array.isArray(gateways)) return gateways[0];
	return gateways;
}

function implicitDefaultUiGateway(config: GatewayConfig, gateway: string) {
	return Boolean(config.gateways?.default) && gateway === 'default';
}
