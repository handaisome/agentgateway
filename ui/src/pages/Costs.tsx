import { Button, Input, Table, Tag } from 'antd';
import { Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import { ConfigSaveButton } from '@/components/ConfigDiffDrawer';
import { EmptyState, formatNumber, PageHeader, Panel, StatusBanner } from '@/components/Primitives';
import {
	type CostCatalogSource,
	configuredCostSources,
	refreshBaseCostsAndConfigure
} from '@/costs';
import {
	takeHybridFileWriteOverride,
	useConfigResourcesByKind,
	useRawGatewayConfig,
	useRuntimeInfo,
	useUpdateConfig,
	useUpsertConfigResource
} from '@/hooks';
import { useI18n } from '@/i18n';

type CustomCostRow = {
	provider: string;
	model: string;
	input: string;
	output: string;
	cacheRead: string;
	cacheWrite: string;
};

const CUSTOM_COST_COLUMNS: Array<{
	title: string;
	titleKey: string;
	field: keyof CustomCostRow;
	placeholder: string;
	rate?: boolean;
}> = [
	{
		title: 'Provider',
		titleKey: 'costs.custom.column.provider',
		field: 'provider',
		placeholder: 'openai'
	},
	{
		title: 'Model',
		titleKey: 'costs.custom.column.model',
		field: 'model',
		placeholder: 'gpt-5-mini'
	},
	{
		title: 'Input',
		titleKey: 'costs.custom.column.input',
		field: 'input',
		placeholder: '0.25',
		rate: true
	},
	{
		title: 'Output',
		titleKey: 'costs.custom.column.output',
		field: 'output',
		placeholder: '2.00',
		rate: true
	},
	{
		title: 'Cache read',
		titleKey: 'costs.custom.column.cacheRead',
		field: 'cacheRead',
		placeholder: '0.025',
		rate: true
	},
	{
		title: 'Cache write',
		titleKey: 'costs.custom.column.cacheWrite',
		field: 'cacheWrite',
		placeholder: '0.30',
		rate: true
	}
];

type DisplayCostSource = CostCatalogSource & {
	storage: 'Database' | 'File';
	label: string;
	labelKey?: string;
};

export function CostsPage() {
	const { t } = useI18n();
	const runtime = useRuntimeInfo();
	const hybrid = runtime.data?.ui.configStoreMode === 'hybrid';
	const rawConfig = useRawGatewayConfig();
	const catalogQuery = useConfigResourcesByKind('modelCatalog', { enabled: hybrid });
	const configDataLoading = runtime.isLoading || rawConfig.isLoading || catalogQuery.isLoading;
	const configDataError = runtime.error ?? rawConfig.error ?? catalogQuery.error;
	const customCostsUnavailable =
		configDataLoading || Boolean(configDataError) || catalogQuery.forbidden;
	const updateConfig = useUpdateConfig();
	const upsertResource = useUpsertConfigResource();
	const [refreshing, setRefreshing] = useState(false);
	const [message, setMessage] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const catalog = useMemo(
		() =>
			catalogQuery.data?.resources.find(resource => resource.source === 'database')?.value ?? {},
		[catalogQuery.data]
	);
	const sources = useMemo(
		() => [
			...databaseCostSources(catalog),
			...configuredCostSources(rawConfig.data).map(fileCostSource)
		],
		[rawConfig.data, catalog]
	);
	const baseFile = useMemo(
		() => configuredCostSources(rawConfig.data).find(source => source.file)?.file,
		[rawConfig.data]
	);
	const customRows = useMemo(
		() =>
			inlineCostRows(
				hybrid
					? catalog.custom === undefined
						? []
						: [{ inline: catalog.custom }]
					: catalog.custom === undefined
						? sources
						: [{ inline: catalog.custom }]
			),
		[catalog.custom, hybrid, sources]
	);
	const saving = updateConfig.isPending || upsertResource.isPending;
	const [editingCustom, setEditingCustom] = useState(false);
	const [customDraft, setCustomDraft] = useState<CustomCostRow[]>(customRows);
	const [customError, setCustomError] = useState<string | null>(null);

	useEffect(() => {
		if (!editingCustom) setCustomDraft(customRows);
	}, [customRows, editingCustom]);

	async function refreshCosts() {
		// ConfigSaveButton records file overrides for useUpdateConfig, but this endpoint writes the catalog directly.
		if (hybrid && baseFile) takeHybridFileWriteOverride();
		setRefreshing(true);
		setError(null);
		setMessage(null);
		try {
			const refreshed = await refreshBaseCostsAndConfigure(updateConfig);
			if (hybrid) await catalogQuery.refetch();
			setMessage(
				t(
					'costs.page.refreshed',
					'Base cost catalog refreshed: {models} models from {providers} providers.',
					{
						models: formatNumber(refreshed.models),
						providers: formatNumber(refreshed.providers)
					}
				)
			);
		} catch (err) {
			setError(
				err instanceof Error
					? err.message
					: t('costs.page.refreshError', 'Failed to refresh base cost catalog')
			);
		} finally {
			setRefreshing(false);
		}
	}

	return (
		<div className="page-stack">
			<PageHeader
				title={t('costs.page.title', 'LLM Costs')}
				description={t(
					'costs.page.description',
					'Manage model cost catalogs used for analytics and request cost attribution.'
				)}
				actions={
					<ConfigSaveButton
						disabled={refreshing || saving}
						allowHybridWrite={!baseFile}
						hybridFileWriteMessage={t(
							'costs.page.hybridWriteMessage',
							'Base costs are stored in {file}. File writes are disabled in hybrid mode.',
							{ file: baseFile ?? '' }
						)}
						onClick={() => void refreshCosts()}
					>
						<RefreshCw size={16} />
						{t('costs.page.refresh', 'Refresh base costs')}
					</ConfigSaveButton>
				}
			/>
			{configDataLoading ? (
				<StatusBanner
					state="loading"
					title={t('costs.page.loading', 'Loading cost configuration')}
				/>
			) : configDataError ? (
				<StatusBanner
					state="bad"
					title={t('costs.page.configUnavailable', 'Configuration API unavailable')}
				>
					{configDataError.message}
				</StatusBanner>
			) : catalogQuery.forbidden ? (
				<StatusBanner
					state="warn"
					title={t('costs.page.catalogHiddenTitle', 'Database catalog is hidden')}
				>
					{t(
						'costs.page.catalogHiddenBody',
						'Your access does not include viewing the database cost catalog.'
					)}
				</StatusBanner>
			) : null}
			{error ? (
				<StatusBanner state="bad" title={t('costs.page.refreshFailed', 'Cost refresh failed')}>
					{error}
				</StatusBanner>
			) : null}
			{message ? <StatusBanner state="ok" title={message} /> : null}
			<Panel>
				<div className="editor-title">
					<div>
						<h3>{t('costs.sources.title', 'Catalog sources')}</h3>
						<p>
							{t(
								'costs.sources.description',
								'Sources are merged in order. Database sources load first, and later file sources override them.'
							)}
						</p>
					</div>
				</div>
				{sources.length ? (
					<Table
						size="middle"
						pagination={false}
						rowKey="key"
						dataSource={sources.map((source, key) => ({ ...source, key }))}
						columns={[
							{
								title: t('costs.sources.storage', 'Storage'),
								key: 'storage',
								render: (_, source) => (
									<Tag>
										{source.storage === 'Database'
											? t('costs.sources.storageDatabase', 'Database')
											: t('costs.sources.storageFile', 'File')}
									</Tag>
								)
							},
							{
								title: t('costs.sources.source', 'Source'),
								key: 'source',
								render: (_, source) => (
									<code>{source.labelKey ? t(source.labelKey, source.label) : source.label}</code>
								)
							},
							{
								title: t('costs.sources.type', 'Type'),
								key: 'type',
								render: (_, source) => sourceType(source, t)
							}
						]}
					/>
				) : !customCostsUnavailable ? (
					<EmptyState
						title={t('costs.sources.emptyTitle', 'Using the embedded cost catalog')}
						description={t(
							'costs.sources.emptyDescription',
							'Agentgateway includes a built-in catalog of model pricing. Refresh the base catalog to get the latest pricing data.'
						)}
					/>
				) : null}
			</Panel>
			<Panel>
				<div className="editor-title">
					<div>
						<h3>{t('costs.custom.title', 'Custom costs')}</h3>
						<p>
							{t(
								'costs.custom.description',
								'Inline overrides stored in this gateway configuration. Values are USD per 1M tokens.'
							)}
						</p>
					</div>
					<div className="button-row compact">
						{editingCustom ? (
							<>
								<Button
									disabled={saving}
									onClick={() => {
										setCustomDraft(customRows);
										setCustomError(null);
										setEditingCustom(false);
									}}
								>
									{t('costs.custom.cancel', 'Cancel')}
								</Button>
								<Button
									type="primary"
									loading={saving}
									disabled={customCostsUnavailable || refreshing}
									onClick={() => void saveCustomCosts()}
								>
									{t('costs.custom.save', 'Save')}
								</Button>
							</>
						) : (
							<Button disabled={customCostsUnavailable} onClick={() => setEditingCustom(true)}>
								{t('costs.custom.edit', 'Edit')}
							</Button>
						)}
					</div>
				</div>
				{customError ? (
					<StatusBanner state="bad" title={t('costs.custom.invalid', 'Invalid custom costs')}>
						{customError}
					</StatusBanner>
				) : null}
				<Table
					size="middle"
					pagination={false}
					rowKey="key"
					scroll={{ x: 920 }}
					locale={{ emptyText: t('costs.custom.empty', 'No custom costs.') }}
					dataSource={(editingCustom ? customDraft : customRows).map((row, key) => ({
						...row,
						key
					}))}
					columns={[
						...CUSTOM_COST_COLUMNS.map(column => {
							const columnTitle = t(column.titleKey, column.title);
							return {
								title: columnTitle,
								key: column.field,
								render: (_: unknown, row: CustomCostRow & { key: number }) =>
									editingCustom ? (
										<Input
											aria-label={columnTitle}
											className={column.rate ? 'cost-rate-input' : undefined}
											value={row[column.field]}
											placeholder={column.placeholder}
											onChange={event =>
												patchCustomRow(row.key, { [column.field]: event.target.value })
											}
										/>
									) : column.rate ? (
										displayRate(row[column.field])
									) : (
										row[column.field]
									)
							};
						}),
						...(editingCustom
							? [
									{
										key: 'actions',
										onHeaderCell: () => ({ 'aria-label': t('costs.custom.actions', 'Actions') }),
										width: 56,
										render: (_: unknown, row: CustomCostRow & { key: number }) => (
											<Button
												danger
												aria-label={t('costs.custom.removeRow', 'Remove custom cost')}
												icon={<Trash2 size={15} />}
												onClick={() =>
													setCustomDraft(current =>
														current.filter((_, itemIndex) => itemIndex !== row.key)
													)
												}
											/>
										)
									}
								]
							: [])
					]}
				/>
				{editingCustom ? (
					<div className="button-row custom-cost-actions">
						<Button
							icon={<Plus size={16} />}
							onClick={() => setCustomDraft(current => [...current, emptyCustomCostRow()])}
						>
							{t('costs.custom.addRow', 'Add model cost')}
						</Button>
					</div>
				) : null}
			</Panel>
		</div>
	);

	function patchCustomRow(index: number, patch: Partial<CustomCostRow>) {
		setCustomDraft(current =>
			current.map((row, itemIndex) => (itemIndex === index ? { ...row, ...patch } : row))
		);
	}

	async function saveCustomCosts() {
		setCustomError(null);
		const validationError = validateCustomRows(customDraft, t);
		if (validationError) {
			setCustomError(validationError);
			return;
		}
		try {
			await upsertResource.mutateAsync({
				kind: 'modelCatalog',
				value: {
					...catalog,
					custom: inlineCatalog(customDraft)
				}
			});
			setEditingCustom(false);
		} catch (err) {
			setCustomError(
				err instanceof Error
					? err.message
					: t('costs.custom.saveFailed', 'Failed to save custom costs')
			);
		}
	}
}

function databaseCostSources(catalog: { base?: unknown; custom?: unknown }): DisplayCostSource[] {
	const sources: DisplayCostSource[] = [];
	if (catalog.base !== undefined) {
		sources.push({
			inline: catalog.base,
			storage: 'Database',
			label: 'Base catalog',
			labelKey: 'costs.sources.baseCatalog'
		});
	}
	if (catalog.custom !== undefined) {
		sources.push({
			inline: catalog.custom,
			storage: 'Database',
			label: 'Custom overrides',
			labelKey: 'costs.sources.customOverrides'
		});
	}
	return sources;
}

function fileCostSource(source: CostCatalogSource): DisplayCostSource {
	if (source.file) return { ...source, storage: 'File', label: source.file };
	if ('inline' in source)
		return {
			...source,
			storage: 'File',
			label: 'Custom inline overlay',
			labelKey: 'costs.sources.inlineOverlay'
		};
	return {
		...source,
		storage: 'File',
		label: 'Unknown source',
		labelKey: 'costs.sources.unknownSource'
	};
}

function sourceType(source: CostCatalogSource, t: ReturnType<typeof useI18n>['t']) {
	if (source.file) return t('costs.sources.typeFile', 'File');
	if ('inline' in source) return t('costs.sources.typeInline', 'Inline');
	return t('costs.sources.typeUnknown', 'Unknown');
}

function emptyCustomCostRow(): CustomCostRow {
	return {
		provider: '',
		model: '',
		input: '',
		output: '',
		cacheRead: '',
		cacheWrite: ''
	};
}

function inlineCostRows(sources: CostCatalogSource[]): CustomCostRow[] {
	const rows: CustomCostRow[] = [];
	for (const source of sources) {
		if (!('inline' in source)) continue;
		const providers = record(source.inline)?.providers;
		for (const [providerName, provider] of Object.entries(record(providers))) {
			const models = record(provider).models;
			for (const [modelName, model] of Object.entries(record(models))) {
				const rates = record(model).rates;
				rows.push({
					provider: providerName,
					model: modelName,
					input: stringValue(record(rates).input),
					output: stringValue(record(rates).output),
					cacheRead: stringValue(record(rates).cacheRead),
					cacheWrite: stringValue(record(rates).cacheWrite)
				});
			}
		}
	}
	return rows.sort(
		(a, b) => a.provider.localeCompare(b.provider) || a.model.localeCompare(b.model)
	);
}

function inlineCatalog(rows: CustomCostRow[]) {
	const providers: Record<string, { models: Record<string, { rates: Record<string, string> }> }> =
		{};
	for (const row of rows) {
		const provider = row.provider.trim();
		const model = row.model.trim();
		if (!provider || !model) continue;
		const rates = cleanRates({
			input: row.input,
			output: row.output,
			cacheRead: row.cacheRead,
			cacheWrite: row.cacheWrite
		});
		if (!Object.keys(rates).length) continue;
		providers[provider] = providers[provider] ?? { models: {} };
		providers[provider].models[model] = { rates };
	}
	return { providers };
}

function cleanRates(rates: Record<string, string>) {
	return Object.fromEntries(
		Object.entries(rates)
			.map(([key, value]) => [key, value.trim()])
			.filter(([, value]) => value)
	);
}

function validateCustomRows(rows: CustomCostRow[], t: ReturnType<typeof useI18n>['t']) {
	for (const row of rows) {
		const hasAny = Object.values(row).some(value => value.trim());
		if (!hasAny) continue;
		if (!row.provider.trim())
			return t('costs.custom.providerRequired', 'Provider is required for every custom cost row.');
		if (!row.model.trim())
			return t('costs.custom.modelRequired', 'Model is required for every custom cost row.');
		const rates = [row.input, row.output, row.cacheRead, row.cacheWrite].filter(value =>
			value.trim()
		);
		if (!rates.length)
			return t('costs.custom.needsRate', '{provider}/{model} needs at least one rate.', {
				provider: row.provider,
				model: row.model
			});
		for (const rate of rates) {
			if (!/^\d+(\.\d{1,6})?$/.test(rate.trim()))
				return t(
					'costs.custom.invalidRate',
					'Invalid rate "{rate}". Use a non-negative decimal with up to 6 decimal places.',
					{ rate: rate.trim() }
				);
		}
	}
	return null;
}

function displayRate(value: string) {
	return value || '—';
}

function record(value: unknown): Record<string, unknown> {
	return value && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

function stringValue(value: unknown) {
	return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}
