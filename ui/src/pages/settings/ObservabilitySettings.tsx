import { useI18n } from '@/i18n';
import { PolicyCatalogPage } from '@/pages/Policies';
import type { PolicyKey } from '@/policies/types';

const observabilityKeys: PolicyKey[] = ['tracing', 'accessLog'];

export function ObservabilitySettingsPage() {
	const { t } = useI18n();
	return (
		<PolicyCatalogPage
			title={t('settings.observability.title', 'Observability')}
			description={t(
				'settings.observability.description',
				'Configure tracing and access logs for all traffic.'
			)}
			schemaRoot="LocalFrontendPolicies"
			resourceKind="frontend.policy"
			sections={[
				{
					title: t('settings.observability.frontendPolicies', 'Frontend policies'),
					keys: observabilityKeys
				}
			]}
			policyKeys={observabilityKeys}
			yamlDescription={t(
				'settings.observability.yamlDescription',
				'Read-only view of frontend policies.'
			)}
			onSavePolicy={(next, key, value) => {
				next.frontendPolicies ??= {};
				(next.frontendPolicies as Record<string, unknown>)[key] = value;
			}}
		/>
	);
}
