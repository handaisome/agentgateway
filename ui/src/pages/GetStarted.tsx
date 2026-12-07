import { useNavigate } from '@tanstack/react-router';
import { Button } from 'antd';
import { useEffect, useState } from 'react';

import type { RuntimeInfo } from '@/api/runtimeApi';
import { gatewayOptions } from '@/components/GatewayBindingEditor';
import {
	ButtonLink,
	Dropdown,
	FieldGroup,
	PageHeader,
	Panel,
	StatusBanner
} from '@/components/Primitives';
import { startupGatewayRefs } from '@/config';
import {
	runtimeConfigError,
	useConfigResourcesByKind,
	useEnableSurface,
	useRawGatewayConfig,
	useRuntimeInfo
} from '@/hooks';
import { useI18n } from '@/i18n';
import { trafficGatewayMap } from '@/traffic';

type SurfaceKind = 'llm' | 'mcp' | 'traffic';

const surfaceConfig: Record<
	SurfaceKind,
	{
		title: string;
		titleKey: string;
		description: string;
		descriptionKey: string;
		enabled: (config: RuntimeInfo['config']) => boolean;
		destination: string;
		destinationLabel: string;
		destinationLabelKey: string;
	}
> = {
	llm: {
		title: 'Enable LLM',
		titleKey: 'getStarted.llm.title',
		description: 'Add LLM settings to the configuration, then set up models.',
		descriptionKey: 'getStarted.llm.description',
		enabled: config => Boolean(config?.llm),
		destination: '/llm/models',
		destinationLabel: 'Continue to models',
		destinationLabelKey: 'getStarted.continueToModels'
	},
	mcp: {
		title: 'Enable MCP',
		titleKey: 'getStarted.mcp.title',
		description: 'Add MCP settings to the configuration, then connect servers.',
		descriptionKey: 'getStarted.mcp.description',
		enabled: config => Boolean(config?.mcp),
		destination: '/mcp/servers',
		destinationLabel: 'Continue to servers',
		destinationLabelKey: 'getStarted.continueToServers'
	},
	traffic: {
		title: 'Enable Traffic',
		titleKey: 'getStarted.traffic.title',
		description: 'Add traffic settings to the configuration, then set up gateways and routes.',
		descriptionKey: 'getStarted.traffic.description',
		enabled: config => Boolean(config?.traffic),
		destination: '/traffic/gateways',
		destinationLabel: 'Continue to gateways',
		destinationLabelKey: 'getStarted.continueToGateways'
	}
};

export function LlmGetStartedPage() {
	return <GetStartedPage surface="llm" />;
}

export function McpGetStartedPage() {
	return <GetStartedPage surface="mcp" />;
}

export function TrafficGetStartedPage() {
	return <GetStartedPage surface="traffic" />;
}

function GetStartedPage(props: { surface: SurfaceKind }) {
	const runtime = useRuntimeInfo();
	// The gateway choice is offered for LLM and MCP only.
	const chooseGateway = props.surface === 'llm' || props.surface === 'mcp';
	const rawConfig = useRawGatewayConfig({ enabled: chooseGateway });
	const gatewayQuery = useConfigResourcesByKind('traffic.gateway', { enabled: chooseGateway });
	const enableSurface = useEnableSurface();
	const navigate = useNavigate();
	const { t } = useI18n();
	const surface = surfaceConfig[props.surface];
	const loading = runtime.isLoading || rawConfig.isLoading || gatewayQuery.isLoading;
	const configError =
		runtime.error ?? rawConfig.error ?? gatewayQuery.error ?? runtimeConfigError(runtime.data);
	const enabled = surface.enabled(runtime.data?.config);
	const [gateway, setGateway] = useState('');
	const gateways = { gateways: trafficGatewayMap(gatewayQuery.data?.resources) };
	const options = gatewayOptions(gateways);
	const defaultGateways = startupGatewayRefs({ ...gateways, ui: rawConfig.data?.ui });

	useEffect(() => {
		if (!loading && !configError && enabled) {
			void navigate({ to: surface.destination, replace: true });
		}
	}, [configError, enabled, loading, navigate, surface.destination]);

	async function enable() {
		if (enabled) {
			void navigate({ to: surface.destination });
			return;
		}
		try {
			await enableSurface.mutateAsync({
				surface: props.surface,
				gateway: gateway || undefined
			});
			void navigate({ to: surface.destination });
		} catch {
			// The enable mutation exposes the save error.
		}
	}

	if (!loading && !configError && enabled) {
		return (
			<div className="page-stack">
				<StatusBanner
					state="loading"
					title={t('getStarted.opening', 'Opening {destination}', {
						destination: t(surface.destinationLabelKey, surface.destinationLabel).toLowerCase()
					})}
				/>
			</div>
		);
	}

	return (
		<div className="page-stack">
			<PageHeader
				title={t(surface.titleKey, surface.title)}
				description={t(surface.descriptionKey, surface.description)}
			/>

			{loading ? (
				<StatusBanner
					state="loading"
					title={t('getStarted.loadingConfig', 'Loading gateway configuration')}
				/>
			) : null}
			{configError ? (
				<StatusBanner
					state="bad"
					title={t('getStarted.configApiUnavailable', 'Configuration API unavailable')}
				>
					{configError.message}
				</StatusBanner>
			) : null}
			{enableSurface.isError ? (
				<StatusBanner state="bad" title={t('getStarted.saveFailed', 'Save failed')}>
					{enableSurface.error?.message}
				</StatusBanner>
			) : null}

			<Panel className="surface-enable-panel">
				{!enabled && chooseGateway ? (
					<details className="schema-details">
						<summary>{t('getStarted.advanced', 'Advanced')}</summary>
						<FieldGroup label={t('getStarted.gateway', 'Gateway')}>
							<Dropdown
								ariaLabel={t('getStarted.gateway', 'Gateway')}
								value={gateway}
								onChange={setGateway}
								options={[
									{
										value: '',
										label: t('getStarted.automatic', 'Automatic ({gateways})', {
											gateways: Array.isArray(defaultGateways)
												? defaultGateways.join(', ')
												: defaultGateways
										}),
										description: options.length
											? t('getStarted.useConfiguredGateway', 'Use the configured gateway.')
											: t('getStarted.createDefaultGateway', 'Create a default gateway.')
									},
									...options
								]}
							/>
						</FieldGroup>
					</details>
				) : null}

				<div className="button-row">
					{enabled ? (
						<ButtonLink color="primary" variant="solid" to={surface.destination}>
							{t(surface.destinationLabelKey, surface.destinationLabel)}
						</ButtonLink>
					) : (
						<Button
							type="primary"
							disabled={loading || Boolean(configError) || enableSurface.isPending}
							onClick={() => void enable()}
						>
							{t('getStarted.enable', 'Enable')}
						</Button>
					)}
					<ButtonLink to="/">{t('getStarted.backToHome', 'Back to home')}</ButtonLink>
				</div>
			</Panel>
		</div>
	);
}
