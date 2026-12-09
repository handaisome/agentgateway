import { createLink } from '@tanstack/react-router';
import { Button, Input, InputNumber, Table, Tag } from 'antd';
import {
	Activity,
	FileText,
	GitBranch,
	Pencil,
	Play,
	Plus,
	ShieldCheck,
	SlidersHorizontal,
	Trash2
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useEffect, useMemo, useState } from 'react';

import { CatalogModelSelector } from '@/components/CatalogModelSelector';
import { ConfigDiffSaveActions } from '@/components/ConfigDiffDrawer';
import {
	LostFieldsWarning,
	UnsupportedInForm,
	useMergedEdits,
	useRowKeys
} from '@/components/EditorContracts';
import { MiniMonacoEditor } from '@/components/MiniMonacoEditor';
import {
	ButtonLink,
	ConfirmDialog,
	Drawer,
	Dropdown,
	EmptyState,
	Field,
	FieldGroup,
	PageHeader,
	Panel,
	SegmentedControl,
	StatusBanner,
	Tooltip
} from '@/components/Primitives';
import { ProviderIcon } from '@/components/ProviderIcon';
import { WildcardModelSelector } from '@/components/WildcardModelSelector';
import {
	invalidProviderApiKey,
	isDatabaseConfigResource,
	makeEmptyModel,
	makeEmptyVirtualModel,
	modelIdentity,
	modelWarnings,
	providerDisplayName,
	providerLabel,
	providerReferenceName
} from '@/config';
import type {
	LocalLLMConditionalRouting,
	LocalLLMConditionalTarget,
	LocalLLMFailoverRouting,
	LocalLLMParams,
	LocalLLMWeightedRouting
} from '@/gateway-config';
import {
	resetFinishedSaves,
	useConfigDumpMode,
	useConfigResourcesByKind,
	useDeleteConfigResource,
	useRuntimeInfo,
	useUpsertConfigResource
} from '@/hooks';
import { type I18nValue, useI18n } from '@/i18n';
import { modelLabel, modelOptionValue, modelSubtitle } from '@/modelLabel';
import {
	catalogProviderName,
	concreteModelName,
	isWildcardModelName,
	selectedConfiguredModelName
} from '@/modelResolution';
import { DumpModelsView } from '@/pages/models/DumpModelsView';
import { ModelMatchesEditor, normalizeMatches } from '@/pages/models/ModelMatchesEditor';
import {
	HeaderModifierEditor,
	HealthPolicyEditor,
	headerModifierSummary,
	healthSummary,
	PromptCachingEditor,
	promptCachingSummary,
	YamlMappingEditor
} from '@/pages/models/ModelPolicyEditors';
import {
	clearModelSearch,
	type ModelHash,
	modelFromProviderReference,
	modelHashFromUrl,
	providerFromUrl,
	setModelHash
} from '@/pages/models/modelRouteState';
import { ProviderConfigEditor } from '@/pages/models/ProviderConfigEditor';
import {
	defaultVirtualTargetModel,
	failoverTargetGroups,
	isIncompleteWildcardTarget,
	modelTargetOptions,
	virtualModelStrategy,
	virtualModelSummary
} from '@/pages/models/virtualModelUtils';
import { ReadonlyModeBanner } from '@/pages/traffic/TrafficConfigDumpPanel';
import { AuthorizationPolicyEditor } from '@/policies/AuthorizationPolicyEditor';
import { KeyValueEditor } from '@/policies/PolicyFormControls';
import { CollapsiblePolicySection } from '@/policies/PolicyLayout';
import { cleanEmpty, parseYamlText, toYamlText } from '@/policies/policyUtils';
import type { AuthorizationDraft } from '@/policies/types';
import { randomUuid } from '@/randomUuid';
import { type SchemaHelp, useSchemaHelp } from '@/schemaHelp';
import type { LlmModel, LlmProvider, LlmVirtualModel, ProviderName } from '@/types';

const TagLink = createLink(Tag);

type ModelRow =
	| { kind: 'model'; model: LlmModel; source: 'file' | 'database' }
	| { kind: 'virtual'; model: LlmVirtualModel; source: 'file' | 'database' };
type VirtualRoutingStrategy = 'weighted' | 'failover' | 'conditional';
type ConditionalVirtualTarget = NonNullable<
	LlmVirtualModel['routing']['conditional']
>['targets'][number];
type FailoverVirtualTarget = NonNullable<LlmVirtualModel['routing']['failover']>['targets'][number];

export function ModelsPage() {
	const { t } = useI18n();
	const mode = useConfigDumpMode();
	if (mode.isLoading) {
		return (
			<div className="page-stack">
				<PageHeader
					title={t('models.page.title', 'LLM Models')}
					description={t(
						'models.page.description',
						'Configure the models callers can request and the providers that serve them.'
					)}
				/>
				<Panel>
					<StatusBanner
						state="loading"
						title={t('models.page.detectingMode', 'Detecting model configuration mode')}
					/>
				</Panel>
			</div>
		);
	}
	if (mode.data?.mode === 'dump') {
		return (
			<div className="page-stack">
				<PageHeader
					title={t('models.page.title', 'LLM Models')}
					description={t(
						'models.page.dumpDescription',
						'Read-only model inventory from the active gateway dump.'
					)}
				/>
				<ReadonlyModeBanner />
				<DumpModelsView models={mode.data.dump.models ?? []} />
			</div>
		);
	}
	return <ModelsEditorPage />;
}

function ModelsEditorPage() {
	const { t } = useI18n();
	const runtime = useRuntimeInfo();
	const hybrid = runtime.data?.ui.configStoreMode === 'hybrid';
	const modelQuery = useConfigResourcesByKind('llm.model');
	const virtualModelQuery = useConfigResourcesByKind('llm.virtualModel');
	const providerQuery = useConfigResourcesByKind('llm.provider');
	const modelResources = modelQuery.data?.resources;
	const virtualModelResources = virtualModelQuery.data?.resources;
	const providerResources = providerQuery.data?.resources;
	const models = useMemo(
		() => modelResources?.map(resource => resource.value) ?? [],
		[modelResources]
	);
	const virtualModels = useMemo(
		() => virtualModelResources?.map(resource => resource.value) ?? [],
		[virtualModelResources]
	);
	const providers = useMemo(
		() => providerResources?.map(resource => resource.value) ?? [],
		[providerResources]
	);
	const isLoading =
		runtime.isLoading ||
		modelQuery.isLoading ||
		virtualModelQuery.isLoading ||
		providerQuery.isLoading;
	const error = runtime.error ?? modelQuery.error ?? virtualModelQuery.error ?? providerQuery.error;
	const upsertResource = useUpsertConfigResource();
	const deleteResource = useDeleteConfigResource();
	const help = useSchemaHelp();
	const [editing, setEditing] = useState<{
		previousId?: string;
		model: LlmModel;
	} | null>(() => {
		const provider = providerFromUrl();
		return provider ? { model: modelFromProviderReference(provider) } : null;
	});
	const [editingVirtual, setEditingVirtual] = useState<{
		previousName?: string;
		model: LlmVirtualModel;
	} | null>(null);
	const [deleting, setDeleting] = useState<{
		kind: 'model' | 'virtual model';
		id: string;
		name: string;
	} | null>(null);
	const [modelHash, setModelHashState] = useState<ModelHash | null>(() => modelHashFromUrl());
	const hashEditModel =
		modelHash?.kind === 'edit'
			? (models.find(model => modelIdentity(model) === modelHash.modelId) ??
				models.find(model => model.name === modelHash.modelId) ??
				null)
			: null;
	const activeEditing =
		editing ??
		(modelHash?.kind === 'add' && modelHash.type === 'model'
			? { model: makeEmptyModel() }
			: null) ??
		(hashEditModel
			? {
					previousId: modelIdentity(hashEditModel),
					model: structuredClone(hashEditModel)
				}
			: null);
	const activeVirtualEditing =
		editingVirtual ??
		(modelHash?.kind === 'add' && modelHash.type === 'virtual'
			? { model: makeEmptyVirtualModel(defaultVirtualTargetModel(models)) }
			: null);
	const editingDatabaseModel = Boolean(
		hybrid &&
			activeEditing &&
			(!activeEditing.previousId ||
				isDatabaseConfigResource(modelResources, 'llm.model', activeEditing.previousId))
	);
	const editingDatabaseVirtualModel = Boolean(
		hybrid &&
			activeVirtualEditing &&
			(!activeVirtualEditing.previousName ||
				isDatabaseConfigResource(
					virtualModelResources,
					'llm.virtualModel',
					activeVirtualEditing.previousName
				))
	);
	const modelRows: ModelRow[] = [
		...(modelResources ?? []).map(({ source, value }) => ({
			kind: 'model' as const,
			model: value,
			source
		})),
		...(virtualModelResources ?? []).map(({ source, value }) => ({
			kind: 'virtual' as const,
			model: value,
			source
		}))
	];

	useEffect(() => {
		function syncSelectedFromUrl() {
			resetFinishedSaves(upsertResource, deleteResource);
			setEditing(null);
			setEditingVirtual(null);
			setModelHashState(modelHashFromUrl());
		}
		window.addEventListener('hashchange', syncSelectedFromUrl);
		window.addEventListener('popstate', syncSelectedFromUrl);
		return () => {
			window.removeEventListener('hashchange', syncSelectedFromUrl);
			window.removeEventListener('popstate', syncSelectedFromUrl);
		};
	}, [deleteResource, upsertResource]);

	const saving = upsertResource.isPending || deleteResource.isPending;
	const saveError = upsertResource.error?.message ?? deleteResource.error?.message ?? null;
	const saved = upsertResource.isSuccess || deleteResource.isSuccess;

	function openModelEditor(model: LlmModel) {
		resetSaves();
		setEditing(null);
		setModelHashState({ kind: 'edit', modelId: modelIdentity(model) });
		setModelHash({ kind: 'edit', modelId: modelIdentity(model) }, 'push');
	}

	function openNewModel() {
		resetSaves();
		clearModelSearch();
		setModelHashState(null);
		setEditing(null);
		setModelHashState({ kind: 'add', type: 'model' });
		setModelHash({ kind: 'add', type: 'model' }, 'push');
	}

	function openNewVirtualModel() {
		resetSaves();
		clearModelSearch();
		setEditingVirtual(null);
		setModelHashState({ kind: 'add', type: 'virtual' });
		setModelHash({ kind: 'add', type: 'virtual' }, 'push');
	}

	function closeModelEditor() {
		resetSaves();
		setEditing(null);
		clearModelSearch();
		if (modelHash?.kind === 'edit' || (modelHash?.kind === 'add' && modelHash.type === 'model')) {
			setModelHashState(null);
			setModelHash(null, 'replace');
		}
	}

	function closeVirtualModelEditor() {
		resetSaves();
		setEditingVirtual(null);
		if (modelHash?.kind === 'add' && modelHash.type === 'virtual') {
			setModelHashState(null);
			setModelHash(null, 'replace');
		}
	}

	function resetSaves() {
		resetFinishedSaves(upsertResource, deleteResource);
	}

	function saveModel(model: LlmModel, previousId?: string) {
		if (hybrid) model.id ??= randomUuid();
		upsertResource.mutate(
			{ kind: 'llm.model', value: model, previousId },
			{ onSuccess: closeModelEditor }
		);
	}

	function deleteModel(id: string) {
		deleteResource.mutate(
			{ kind: 'llm.model', id },
			{
				onSuccess: () => setDeleting(null)
			}
		);
	}

	function saveVirtualModel(model: LlmVirtualModel, previousName?: string) {
		upsertResource.mutate(
			{ kind: 'llm.virtualModel', value: model, previousId: previousName },
			{ onSuccess: closeVirtualModelEditor }
		);
	}

	function deleteVirtualModel(name: string) {
		deleteResource.mutate(
			{ kind: 'llm.virtualModel', id: name },
			{
				onSuccess: () => setDeleting(null)
			}
		);
	}

	return (
		<div className="page-stack">
			<PageHeader
				title={t('models.page.title', 'LLM Models')}
				description={t(
					'models.page.description',
					'Configure the models callers can request and the providers that serve them.'
				)}
				actions={
					<div className="button-row">
						<Button icon={<GitBranch size={16} />} onClick={openNewVirtualModel}>
							{t('models.list.addVirtualModel', 'Add virtual model')}
						</Button>
						<Button type="primary" icon={<Plus size={16} />} onClick={openNewModel}>
							{t('models.list.addModel', 'Add model')}
						</Button>
					</div>
				}
			/>

			{saveError && !activeEditing && !activeVirtualEditing ? (
				<StatusBanner state="bad" title={t('models.status.saveFailed', 'Save failed')}>
					{saveError}
				</StatusBanner>
			) : null}
			{saved ? (
				<StatusBanner
					state="ok"
					title={t('models.status.configurationSaved', 'Configuration saved')}
				/>
			) : null}

			<Panel>
				{isLoading ? (
					<StatusBanner state="loading" title={t('models.status.loading', 'Loading models')} />
				) : error ? (
					<StatusBanner
						state="bad"
						title={t('models.status.apiUnavailable', 'Configuration API unavailable')}
					>
						{error.message}
					</StatusBanner>
				) : modelQuery.forbidden && virtualModelQuery.forbidden ? (
					<EmptyState
						title={t('models.empty.hiddenTitle', 'Models are hidden')}
						description={t(
							'models.empty.hiddenDescription',
							'Your access does not include viewing models.'
						)}
					/>
				) : modelRows.length === 0 ? (
					<EmptyState
						title={t('models.empty.noneTitle', 'No models configured')}
						description={t(
							'models.empty.noneDescription',
							'Create the first model to make LLM traffic available through the gateway.'
						)}
						action={
							<div className="button-row">
								<Button type="primary" icon={<Plus size={16} />} onClick={openNewModel}>
									{t('models.list.addModel', 'Add model')}
								</Button>
								<Button icon={<GitBranch size={16} />} onClick={openNewVirtualModel}>
									{t('models.list.addVirtualModel', 'Add virtual model')}
								</Button>
							</div>
						}
					/>
				) : (
					<div className="table-wrap">
						<Table<ModelRow>
							size="middle"
							rowKey={row =>
								row.kind === 'virtual'
									? `virtual:${row.model.name}`
									: `model:${row.model.id ?? modelOptionValue(models, models.indexOf(row.model))}`
							}
							dataSource={modelRows}
							pagination={false}
							columns={[
								{
									title: t('models.table.name', 'Name'),
									key: 'name',
									className: 'strong',
									render: (_, row) => {
										if (row.kind === 'virtual') return row.model.name;
										const subtitle = modelSubtitle(row.model);
										return (
											<>
												{modelLabel(row.model)}
												{subtitle ? <div className="model-name-pattern">{subtitle}</div> : null}
											</>
										);
									}
								},
								...(hybrid
									? [
											{
												title: t('models.table.source', 'Source'),
												key: 'source',
												render: (_: unknown, row: ModelRow) => (
													<Tag>{row.source === 'database' ? 'Database' : 'File'}</Tag>
												)
											}
										]
									: []),
								{
									title: t('models.table.provider', 'Provider'),
									key: 'provider',
									render: (_, row) =>
										row.kind === 'virtual' ? (
											<Tag className="provider-badge" icon={<GitBranch size={14} />}>
												{t('models.table.virtual', 'Virtual')}
											</Tag>
										) : (
											<ModelProviderBadge model={row.model} providers={providers} />
										)
								},
								{
									title: t('models.table.outgoingModel', 'Outgoing model'),
									key: 'outgoing',
									render: (_, row) =>
										row.kind === 'virtual'
											? virtualModelSummary(row.model)
											: row.model.params?.model || t('models.table.incomingModel', 'Incoming model')
								},
								{
									title: t('models.table.policyState', 'Policy state'),
									key: 'policy',
									render: (_, row) =>
										row.kind === 'virtual' ? (
											<Tag color="success">{virtualModelStrategy(row.model)}</Tag>
										) : (
											<ModelPolicyState
												model={row.model}
												warnings={modelWarnings(row.model).length}
											/>
										)
								},
								{
									key: 'actions',
									align: 'right',
									onHeaderCell: () => ({ 'aria-label': t('models.table.actions', 'Actions') }),
									render: (_, row) => {
										const fileOwned = hybrid && row.source === 'file';
										return (
											<div className="row-actions">
												<Tooltip content={t('models.row.openInPlayground', 'Open in playground')}>
													<ButtonLink
														color="default"
														variant="outlined"
														aria-label={t('models.row.openInPlayground', 'Open in playground')}
														icon={<Play size={16} />}
														to="/llm/playground"
														search={{
															model:
																row.kind === 'virtual'
																	? row.model.name
																	: modelOptionValue(models, models.indexOf(row.model))
														}}
													/>
												</Tooltip>
												<Tooltip content={t('models.row.editModel', 'Edit model')}>
													<Button
														aria-label={t('models.row.editModel', 'Edit model')}
														icon={<Pencil size={16} />}
														onClick={() =>
															row.kind === 'virtual'
																? setEditingVirtual({
																		previousName: row.model.name,
																		model: structuredClone(row.model)
																	})
																: openModelEditor(row.model)
														}
													/>
												</Tooltip>
												<Tooltip
													content={
														fileOwned
															? t(
																	'models.row.fileOwnedCannotDelete',
																	'File-owned models cannot be deleted here'
																)
															: t('models.row.deleteModel', 'Delete model')
													}
												>
													<Button
														danger
														aria-label={t('models.row.deleteModel', 'Delete model')}
														icon={<Trash2 size={16} />}
														disabled={saving || fileOwned}
														onClick={() =>
															setDeleting(
																row.kind === 'virtual'
																	? {
																			kind: 'virtual model',
																			id: row.model.name,
																			name: row.model.name
																		}
																	: {
																			kind: 'model',
																			id: modelIdentity(row.model),
																			name: row.model.name
																		}
															)
														}
													/>
												</Tooltip>
											</div>
										);
									}
								}
							]}
						/>
					</div>
				)}
			</Panel>

			{activeEditing ? (
				<ModelEditor
					key={activeEditing.previousId ?? 'new'}
					previousId={activeEditing.previousId}
					initial={activeEditing.model}
					databaseBacked={editingDatabaseModel}
					providers={providers}
					help={help}
					saving={saving}
					saveError={saveError}
					onCancel={closeModelEditor}
					onSave={saveModel}
				/>
			) : null}
			{activeVirtualEditing && !isLoading ? (
				<VirtualModelEditor
					key={activeVirtualEditing.previousName ?? 'new'}
					previousName={activeVirtualEditing.previousName}
					initial={activeVirtualEditing.model}
					databaseBacked={editingDatabaseVirtualModel}
					baseModels={models}
					virtualModels={virtualModels}
					providers={providers}
					help={help}
					saving={saving}
					saveError={saveError}
					onCancel={closeVirtualModelEditor}
					onSave={saveVirtualModel}
				/>
			) : null}
			{deleting ? (
				<ConfirmDialog
					title={t('models.confirm.title', 'Delete {kind}?', {
						kind: deleting.kind === 'virtual model' ? 'virtual model' : 'model'
					})}
					destructive
					confirmLabel={t('models.confirm.label', 'Delete {kind}', {
						kind: deleting.kind === 'virtual model' ? 'virtual model' : 'model'
					})}
					confirmDisabled={saving}
					onCancel={() => setDeleting(null)}
					onConfirm={() =>
						deleting.kind === 'virtual model'
							? deleteVirtualModel(deleting.id)
							: deleteModel(deleting.id)
					}
				>
					<p>
						{t('models.confirm.bodyPrefix', 'Delete')} <strong>{deleting.name}</strong>
						{t('models.confirm.bodySuffix', '? This cannot be undone.')}
					</p>
				</ConfirmDialog>
			) : null}
		</div>
	);
}

type ModelForm = ReturnType<typeof modelFormFrom>;

// The form state for a model: from the saved config, or from raw mode. A model
// without a name matches its provider's default name until one is entered.
function modelFormFrom(model: LlmModel) {
	return {
		// The model itself, for which policy sections start open.
		source: model,
		model:
			model.name || !model.provider
				? model
				: { ...model, name: defaultIncomingModelMatch(model.provider) },
		autoModelMatch: !model.name,
		upstreamMode: initialUpstreamMode(model),
		explicitModel: model.params?.model ?? '',
		customModelExpression: model.transformation?.model ?? 'llmRequest.model',
		transformation: expressionMap(model.transformation),
		finalTransformation: expressionMap(model.finalTransformation),
		health: model.health ?? null,
		defaultsText: optionalMappingYamlText(model.defaults),
		overridesText: optionalMappingYamlText(model.overrides),
		requestHeaders: model.requestHeaders ?? null,
		responseHeaders: model.responseHeaders ?? null,
		promptCaching: model.promptCaching ?? null,
		authorization: (model.authorization as AuthorizationDraft | null) ?? null
	};
}

function ModelEditor(props: {
	initial: LlmModel;
	databaseBacked: boolean;
	providers: LlmProvider[];
	previousId?: string;
	help: SchemaHelp;
	saving: boolean;
	saveError?: string | null;
	onCancel: () => void;
	onSave: (model: LlmModel, previousId?: string) => void;
}) {
	const { t } = useI18n();
	const [form, setForm] = useState(() => modelFormFrom(props.initial));
	const [initialForm] = useState(form);
	const {
		source,
		model,
		upstreamMode,
		explicitModel,
		customModelExpression,
		transformation,
		finalTransformation,
		health,
		defaultsText,
		overridesText,
		requestHeaders,
		responseHeaders,
		promptCaching,
		authorization
	} = form;
	const [policyError, setPolicyError] = useState<string | null>(null);
	const [saveAttempted, setSaveAttempted] = useState(false);
	const warnings = modelWarnings(model);
	const invalidApiKey = invalidProviderApiKey(model.params?.apiKey);
	const providerApiKeyError =
		saveAttempted && invalidApiKey
			? t('models.editor.apiKeyRequired', 'Enter a value, or choose Unset.')
			: null;
	const policyPatch = buildModelPolicyPatch({
		transformation,
		finalTransformation,
		health,
		defaultsText,
		overridesText,
		requestHeaders,
		responseHeaders,
		promptCaching,
		authorization,
		t
	});
	// The gateway applies the transformation to a fixed model, which the form's
	// single upstream model choice cannot show.
	const fixedAndTransformed = Boolean(source.params?.model && source.transformation?.model);
	const built = fixedAndTransformed
		? source
		: (cleanEmpty(
				applyUpstreamMode(
					{
						...model,
						...policyPatch.value,
						matches: normalizeMatches(model.matches)
					},
					upstreamMode,
					explicitModel,
					customModelExpression
				)
			) as LlmModel | undefined);
	const merged = useMergedEdits(props.previousId ? props.initial : undefined, built, [
		'$defs',
		'LocalLLMModels'
	]);
	const preview = merged.value;
	const providerSelected = Boolean(model.provider);

	function update(patch: Partial<ModelForm>) {
		setForm(current => ({ ...current, ...patch }));
	}

	function save() {
		setSaveAttempted(true);
		if (!preview?.provider) return;
		if (invalidApiKey) return;
		if (policyPatch.error) {
			setPolicyError(policyPatch.error);
			return;
		}
		setPolicyError(null);
		props.onSave(preview ?? model, props.previousId);
	}

	function validateBeforeDiff() {
		setSaveAttempted(true);
		if (!preview?.provider) return false;
		if (invalidApiKey) return false;
		if (policyPatch.error) {
			setPolicyError(policyPatch.error);
			return false;
		}
		setPolicyError(null);
		return true;
	}

	return (
		<Drawer
			title={
				props.previousId
					? t('models.editor.editTitle', 'Edit model')
					: t('models.editor.addTitle', 'Add model')
			}
			onClose={props.onCancel}
			dirty={JSON.stringify(form) !== JSON.stringify(initialForm)}
			saving={props.saving}
			error={props.saveError}
			raw={{
				schemaPath: ['$defs', 'LocalLLMModels'],
				value: () => preview ?? model,
				onChange: value => {
					setForm(modelFormFrom(value as LlmModel));
					merged.reset(value);
				},
				empty: makeEmptyModel()
			}}
			footer={requestClose => (
				<ConfigDiffSaveActions
					allowHybridWrite={props.databaseBacked}
					resourceDiff={{
						original: props.previousId ? modelConfigForDisplay(props.initial) : {},
						modified: modelConfigForDisplay(preview)
					}}
					diffTitle={t('models.editor.diffTitle', 'Model resource diff')}
					saveLabel={t('models.editor.saveLabel', 'Save model')}
					saving={props.saving}
					onCancel={requestClose}
					onSave={save}
					beforeDiff={validateBeforeDiff}
				/>
			)}
		>
			{fixedAndTransformed ? (
				<UnsupportedInForm
					supports={t(
						'models.editor.unsupported',
						'either a fixed upstream model or a model transformation'
					)}
				/>
			) : null}
			<LostFieldsWarning lost={merged.lost} />
			<details className="schema-details model-help-details">
				<summary>{t('models.editor.helpSummary', 'Help')}</summary>
				<div className="model-help-copy">
					<p>
						{t(
							'models.editor.helpIntro',
							'Agentgateway routes requests by matching an incoming model name, and then sending it to the configured model. The outgoing model can be passed through from the incoming model, be transformed, or be a static model.'
						)}
					</p>
					<p>{t('models.editor.helpExamples', 'Some examples:')}</p>
					<ul>
						<li>
							{t('models.editor.helpExampleMatch', 'Match')} <code>fast</code>{' '}
							{t('models.editor.helpExampleSendTo', 'and send to')} <code>gpt-mini</code>.
						</li>
						<li>
							{t('models.editor.helpExampleMatch', 'Match')} <code>*</code>{' '}
							{t('models.editor.helpExampleForwardAsIs', 'and forward the model as-is.')}
						</li>
						<li>
							{t('models.editor.helpExampleMatch', 'Match')} <code>openai/*</code>{' '}
							{t('models.editor.helpExampleStripPrefix', 'and strip the')} <code>openai/</code>{' '}
							{t(
								'models.editor.helpExamplePrefixSuffix',
								'prefix, forwarding the remaining model as-is.'
							)}
						</li>
					</ul>
				</div>
			</details>

			<div className="form-grid">
				<Field
					label={t('models.field.incomingModelMatch', 'Incoming model match')}
					path="name"
					tooltip={props.help.field<LlmModel>(
						'LocalLLMModels',
						'name',
						t(
							'models.field.incomingModelMatchTooltip',
							'The model name matched from incoming requests. Use an exact name like gpt-4.1-mini or a wildcard like openai/*.'
						)
					)}
				>
					<Input
						value={model.name}
						onChange={event => {
							const name = event.target.value;
							update({
								model: { ...model, name },
								autoModelMatch: !name.trim() || name === defaultIncomingModelMatch(model.provider)
							});
						}}
						placeholder={model.provider ? defaultIncomingModelMatch(model.provider) : 'openai/*'}
					/>
				</Field>
				<Field
					label={t('models.field.displayName', 'Display name')}
					path="displayName"
					tooltip={props.help.field<LlmModel>(
						'LocalLLMModels',
						'displayName',
						t(
							'models.field.displayNameTooltip',
							'Optional label for lists and pickers. Matching still uses the incoming model match.'
						)
					)}
				>
					<Input
						value={model.displayName ?? ''}
						onChange={event =>
							update({ model: { ...model, displayName: event.target.value || undefined } })
						}
						placeholder={t('models.field.displayNamePlaceholder', 'Defaults to the model match')}
					/>
				</Field>
			</div>

			<ProviderConfigEditor
				provider={model.provider}
				params={model.params}
				auth={model.auth}
				providers={props.providers}
				help={props.help}
				apiKeyError={providerApiKeyError}
				onProviderChange={(provider, params) =>
					setForm(current => {
						const currentDefault = defaultIncomingModelMatch(current.model.provider);
						const nextDefault = defaultIncomingModelMatch(provider);
						const shouldUseDefault =
							current.autoModelMatch ||
							!current.model.name.trim() ||
							current.model.name === currentDefault;
						return {
							...current,
							autoModelMatch: current.autoModelMatch || shouldUseDefault,
							upstreamMode:
								!props.previousId && shouldUseDefault && stripPrefixCandidate(nextDefault)
									? 'strip'
									: current.upstreamMode,
							model: {
								...current.model,
								provider,
								params,
								name: shouldUseDefault ? nextDefault : current.model.name
							}
						};
					})
				}
				onParamsChange={params =>
					setForm(current => ({ ...current, model: { ...current.model, params } }))
				}
				onAuthChange={auth =>
					setForm(current => ({ ...current, model: { ...current.model, auth } }))
				}
			/>

			{providerSelected ? (
				<>
					<UpstreamModelFields
						mode={upstreamMode}
						explicitModel={explicitModel}
						customModelExpression={customModelExpression}
						gatewayModelName={model.name}
						provider={model.provider ? catalogProviderName(model.provider, props.providers) : null}
						help={props.help}
						setMode={value => update({ upstreamMode: value })}
						setExplicitModel={value => update({ explicitModel: value })}
						setCustomModelExpression={value => update({ customModelExpression: value })}
					/>

					<CollapsiblePolicySection
						icon={<SlidersHorizontal size={17} />}
						title={t('models.policies.advanced', 'Advanced')}
						description={t(
							'models.policies.advancedDescription',
							'Match conditions and model-specific policies'
						)}
					>
						<div className="policy-editor-stack">
							<ModelMatchesEditor
								matches={model.matches ?? []}
								onChange={matches => update({ model: { ...model, matches } })}
							/>

							<ModelPoliciesInline
								model={source}
								help={props.help}
								transformation={transformation}
								finalTransformation={finalTransformation}
								health={health}
								defaultsText={defaultsText}
								overridesText={overridesText}
								requestHeaders={requestHeaders}
								responseHeaders={responseHeaders}
								promptCaching={promptCaching}
								authorization={authorization}
								setTransformation={value => update({ transformation: value })}
								setFinalTransformation={value => update({ finalTransformation: value })}
								setHealth={value => update({ health: value })}
								setDefaultsText={value => update({ defaultsText: value })}
								setOverridesText={value => update({ overridesText: value })}
								setRequestHeaders={value => update({ requestHeaders: value })}
								setResponseHeaders={value => update({ responseHeaders: value })}
								setPromptCaching={value => update({ promptCaching: value })}
								setAuthorization={value => update({ authorization: value })}
							/>
						</div>
					</CollapsiblePolicySection>
				</>
			) : null}

			{providerSelected && warnings.length ? (
				<div className="model-warning-block">
					<StatusBanner state="warn" title={t('models.field.warnings', 'Model warnings')}>
						<ul>
							{warnings.map(warning => (
								<li key={warning}>{warning}</li>
							))}
						</ul>
					</StatusBanner>
				</div>
			) : null}
			{policyError ? (
				<StatusBanner
					state="bad"
					title={t('models.editor.invalidModelPolicies', 'Invalid model policies')}
				>
					{policyError}
				</StatusBanner>
			) : null}
		</Drawer>
	);
}

type UpstreamModelMode = 'incoming' | 'explicit' | 'strip' | 'custom';

function UpstreamModelFields(props: {
	mode: UpstreamModelMode;
	explicitModel: string;
	customModelExpression: string;
	gatewayModelName: string;
	provider?: string | null;
	help: SchemaHelp;
	setMode: (mode: UpstreamModelMode) => void;
	setExplicitModel: (model: string) => void;
	setCustomModelExpression: (expression: string) => void;
}) {
	const { t } = useI18n();
	const prefix = stripPrefixCandidate(props.gatewayModelName);
	const mode = prefix || props.mode !== 'strip' ? props.mode : 'incoming';
	const stripLabel = prefix
		? t('models.upstream.stripPrefixNamed', 'Strip {prefix}/', { prefix: prefix.slice(0, -1) })
		: t('models.upstream.stripPrefix', 'Strip prefix');
	return (
		<>
			<FieldGroup
				label={t('models.upstream.outgoingModel', 'Outgoing model')}
				tooltip={props.help.field<LocalLLMParams>('LocalLLMParams', 'model')}
			>
				<SegmentedControl<UpstreamModelMode>
					ariaLabel={t('models.upstream.outgoingModel', 'Outgoing model')}
					value={mode}
					options={[
						{ value: 'incoming', label: t('models.upstream.modeIncoming', 'Incoming model') },
						{ value: 'explicit', label: t('models.upstream.modeExplicit', 'Explicit') },
						...(prefix ? [{ value: 'strip' as const, label: stripLabel }] : []),
						{ value: 'custom', label: t('models.upstream.modeCustom', 'Custom') }
					]}
					onChange={props.setMode}
				/>
			</FieldGroup>

			{mode === 'explicit' ? (
				<Field
					label={t('models.upstream.explicitOutgoingModel', 'Explicit outgoing model')}
					tooltip={props.help.field<LocalLLMParams>('LocalLLMParams', 'model')}
				>
					<CatalogModelSelector
						ariaLabel={t('models.upstream.explicitOutgoingModel', 'Explicit outgoing model')}
						value={props.explicitModel}
						provider={props.provider}
						onChange={props.setExplicitModel}
						placeholder="gpt-4.1-mini"
					/>
				</Field>
			) : null}
			{mode === 'custom' ? (
				<FieldGroup
					label={t('models.upstream.celExpression', 'Model CEL expression')}
					tooltip={props.help.field<LlmModel>('LocalLLMModels', 'transformation')}
				>
					<MiniMonacoEditor
						language="cel"
						value={props.customModelExpression}
						onChange={props.setCustomModelExpression}
						placeholder='llmRequest.model.stripPrefix("anthropic/")'
					/>
				</FieldGroup>
			) : null}
		</>
	);
}

function ModelPoliciesInline(props: {
	model: LlmModel;
	help: SchemaHelp;
	transformation: Record<string, string>;
	finalTransformation: Record<string, string>;
	health: LlmModel['health'];
	defaultsText: string;
	overridesText: string;
	requestHeaders: LlmModel['requestHeaders'];
	responseHeaders: LlmModel['responseHeaders'];
	promptCaching: LlmModel['promptCaching'];
	authorization: AuthorizationDraft | null;
	setTransformation: (value: Record<string, string>) => void;
	setFinalTransformation: (value: Record<string, string>) => void;
	setHealth: (value: LlmModel['health'] | null) => void;
	setDefaultsText: (value: string) => void;
	setOverridesText: (value: string) => void;
	setRequestHeaders: (value: LlmModel['requestHeaders'] | null) => void;
	setResponseHeaders: (value: LlmModel['responseHeaders'] | null) => void;
	setPromptCaching: (value: LlmModel['promptCaching'] | null) => void;
	setAuthorization: (value: AuthorizationDraft | null) => void;
}) {
	const { t } = useI18n();
	const patch = buildModelPolicyPatch({ ...props, t });
	const transformationEnabled = Object.keys(expressionMap(props.model.transformation)).length > 0;
	const finalTransformationEnabled =
		Object.keys(expressionMap(props.model.finalTransformation)).length > 0;
	const defaultsEnabled = Boolean(props.model.defaults && Object.keys(props.model.defaults).length);
	const overridesEnabled = Boolean(
		props.model.overrides && Object.keys(props.model.overrides).length
	);
	return (
		<CollapsiblePolicySection
			icon={<SlidersHorizontal size={17} />}
			title={t('models.policies.modelPolicies', 'Model policies')}
			description={modelPolicySummary({ ...props.model, ...patch.value }, t)}
		>
			<div className="policy-editor-stack">
				<CollapsiblePolicySection
					icon={<SlidersHorizontal size={17} />}
					title={t('models.policies.transformation', 'Transformation')}
					description={
						Object.keys(props.transformation).length
							? t('models.policies.fieldsConfigured', '{count} fields configured', {
									count: Object.keys(props.transformation).length
								})
							: t('models.policies.noFieldsConfigured', 'No fields configured')
					}
					defaultOpen={transformationEnabled}
				>
					<KeyValueEditor
						label={t('models.policies.requestFields', 'LLM request fields')}
						tooltip={props.help.field<LlmModel>('LocalLLMModels', 'transformation')}
						values={props.transformation}
						keyPlaceholder={t('models.policies.fieldNamePlaceholder', 'field name')}
						valuePlaceholder={t('models.policies.celExpressionPlaceholder', 'CEL expression')}
						valueKind="cel"
						onChange={props.setTransformation}
					/>
				</CollapsiblePolicySection>
				<CollapsiblePolicySection
					icon={<SlidersHorizontal size={17} />}
					title={t('models.policies.finalTransformation', 'Final transformation')}
					description={
						Object.keys(props.finalTransformation).length
							? t('models.policies.fieldsConfigured', '{count} fields configured', {
									count: Object.keys(props.finalTransformation).length
								})
							: t('models.policies.noFieldsConfigured', 'No fields configured')
					}
					defaultOpen={finalTransformationEnabled}
				>
					<KeyValueEditor
						label={t('models.policies.providerFields', 'Provider request fields')}
						tooltip={props.help.field<LlmModel>('LocalLLMModels', 'finalTransformation')}
						values={props.finalTransformation}
						keyPlaceholder={t('models.policies.fieldNamePlaceholder', 'field name')}
						valuePlaceholder={t('models.policies.celExpressionPlaceholder', 'CEL expression')}
						valueKind="cel"
						onChange={props.setFinalTransformation}
					/>
				</CollapsiblePolicySection>
				<CollapsiblePolicySection
					icon={<FileText size={17} />}
					title={t('models.policies.defaultValues', 'Default request values')}
					description={
						props.defaultsText.trim()
							? t('models.policies.defaultsConfigured', 'Defaults configured')
							: t('models.policies.noDefaultsConfigured', 'No defaults configured')
					}
					defaultOpen={defaultsEnabled}
				>
					<YamlMappingEditor
						label={t('models.policies.defaultsYaml', 'Defaults YAML')}
						tooltip={props.help.field<LlmModel>('LocalLLMModels', 'defaults')}
						value={props.defaultsText}
						onChange={props.setDefaultsText}
						placeholder="temperature: 0.2"
					/>
				</CollapsiblePolicySection>
				<CollapsiblePolicySection
					icon={<FileText size={17} />}
					title={t('models.policies.overrideValues', 'Override request values')}
					description={
						props.overridesText.trim()
							? t('models.policies.overridesConfigured', 'Overrides configured')
							: t('models.policies.noOverridesConfigured', 'No overrides configured')
					}
					defaultOpen={overridesEnabled}
				>
					<YamlMappingEditor
						label={t('models.policies.overridesYaml', 'Overrides YAML')}
						tooltip={props.help.field<LlmModel>('LocalLLMModels', 'overrides')}
						value={props.overridesText}
						onChange={props.setOverridesText}
						placeholder="stream: false"
					/>
				</CollapsiblePolicySection>
				<CollapsiblePolicySection
					icon={<SlidersHorizontal size={17} />}
					title={t('models.policies.requestHeaders', 'Request headers')}
					description={headerModifierSummary(props.requestHeaders, 'request')}
					defaultOpen={Boolean(props.model.requestHeaders)}
				>
					<HeaderModifierEditor
						value={props.requestHeaders}
						help={props.help}
						onChange={props.setRequestHeaders}
					/>
				</CollapsiblePolicySection>
				<CollapsiblePolicySection
					icon={<SlidersHorizontal size={17} />}
					title={t('models.policies.responseHeaders', 'Response headers')}
					description={headerModifierSummary(props.responseHeaders, 'response')}
					defaultOpen={Boolean(props.model.responseHeaders)}
				>
					<HeaderModifierEditor
						value={props.responseHeaders}
						help={props.help}
						onChange={props.setResponseHeaders}
					/>
				</CollapsiblePolicySection>
				<CollapsiblePolicySection
					icon={<Activity size={17} />}
					title={t('models.policies.health', 'Health')}
					description={healthSummary(props.health)}
					defaultOpen={Boolean(props.model.health)}
				>
					<HealthPolicyEditor health={props.health} help={props.help} onChange={props.setHealth} />
				</CollapsiblePolicySection>
				<CollapsiblePolicySection
					icon={<ShieldCheck size={17} />}
					title={t('models.policies.authorization', 'Authorization')}
					description={authorizationSummary(props.authorization, t)}
					defaultOpen={Boolean(props.model.authorization)}
				>
					<div className="policy-editor-stack compact">
						<AuthorizationPolicyEditor
							key={JSON.stringify(props.authorization ?? null)}
							authorization={props.authorization}
							saving={false}
							onSave={props.setAuthorization}
						/>
						{props.authorization ? (
							<Button onClick={() => props.setAuthorization(null)}>
								{t('models.policies.clearAuthorization', 'Clear authorization')}
							</Button>
						) : null}
					</div>
				</CollapsiblePolicySection>
				<CollapsiblePolicySection
					icon={<SlidersHorizontal size={17} />}
					title={t('models.policies.promptCaching', 'Prompt caching')}
					description={promptCachingSummary(props.promptCaching)}
					defaultOpen={Boolean(props.model.promptCaching)}
				>
					<PromptCachingEditor
						value={props.promptCaching}
						help={props.help}
						onChange={props.setPromptCaching}
					/>
				</CollapsiblePolicySection>
			</div>
		</CollapsiblePolicySection>
	);
}

function buildModelPolicyPatch(args: {
	transformation: Record<string, string>;
	finalTransformation: Record<string, string>;
	health: LlmModel['health'];
	defaultsText: string;
	overridesText: string;
	requestHeaders: LlmModel['requestHeaders'];
	responseHeaders: LlmModel['responseHeaders'];
	promptCaching: LlmModel['promptCaching'];
	authorization: AuthorizationDraft | null;
	t: I18nValue['t'];
}) {
	try {
		const defaults = parseOptionalYamlMapping(args.defaultsText, args.t);
		const overrides = parseOptionalYamlMapping(args.overridesText, args.t);
		const transformation = cleanEmpty(args.transformation) as
			| LlmModel['transformation']
			| undefined;
		const finalTransformation = cleanEmpty(args.finalTransformation) as
			| LlmModel['finalTransformation']
			| undefined;
		const health = cleanEmpty(args.health) as LlmModel['health'] | undefined;
		const requestHeaders = cleanEmpty(args.requestHeaders) as
			| LlmModel['requestHeaders']
			| undefined;
		const responseHeaders = cleanEmpty(args.responseHeaders) as
			| LlmModel['responseHeaders']
			| undefined;
		const promptCaching = cleanEmpty(args.promptCaching) as LlmModel['promptCaching'] | undefined;
		const authorization = cleanEmpty(args.authorization) as LlmModel['authorization'] | undefined;
		return {
			value: {
				defaults,
				overrides,
				transformation:
					transformation && Object.keys(transformation).length ? transformation : null,
				finalTransformation:
					finalTransformation && Object.keys(finalTransformation).length
						? finalTransformation
						: null,
				requestHeaders:
					requestHeaders && Object.keys(requestHeaders).length ? requestHeaders : null,
				responseHeaders:
					responseHeaders && Object.keys(responseHeaders).length ? responseHeaders : null,
				health: health && Object.keys(health).length ? health : null,
				promptCaching: promptCaching && Object.keys(promptCaching).length ? promptCaching : null,
				authorization: authorization && Object.keys(authorization).length ? authorization : null
			} satisfies Partial<LlmModel>,
			error: null
		};
	} catch (error) {
		return {
			value: {},
			// The raw parse error is kept; only the fallback is localized.
			error:
				error instanceof Error
					? error.message
					: args.t('models.policies.invalidConfiguration', 'Invalid policy configuration')
		};
	}
}

function modelPolicySummary(model: Partial<LlmModel>, t: I18nValue['t']) {
	const policies = [
		model.defaults && Object.keys(model.defaults).length
			? t('models.policies.summary.defaults', 'defaults')
			: null,
		model.overrides && Object.keys(model.overrides).length
			? t('models.policies.summary.overrides', 'overrides')
			: null,
		model.transformation && Object.keys(model.transformation).length
			? t('models.policies.summary.transformation', 'transformation')
			: null,
		model.finalTransformation && Object.keys(model.finalTransformation).length
			? t('models.policies.summary.finalTransformation', 'final transformation')
			: null,
		model.requestHeaders ? t('models.policies.summary.requestHeaders', 'request headers') : null,
		model.responseHeaders ? t('models.policies.summary.responseHeaders', 'response headers') : null,
		model.health ? t('models.policies.summary.health', 'health') : null,
		model.authorization ? t('models.policies.summary.authorization', 'authorization') : null,
		model.promptCaching ? t('models.policies.summary.promptCaching', 'prompt caching') : null
	].filter(Boolean);
	return policies.length
		? t('models.policies.summary.configured', '{count} configured', { count: policies.length })
		: t('models.policies.summary.none', 'No model policies configured');
}

function VirtualModelEditor(props: {
	initial: LlmVirtualModel;
	databaseBacked: boolean;
	previousName?: string;
	baseModels: LlmModel[];
	virtualModels: LlmVirtualModel[];
	providers: LlmProvider[];
	help: SchemaHelp;
	saving: boolean;
	saveError?: string | null;
	onCancel: () => void;
	onSave: (model: LlmVirtualModel, previousName?: string) => void;
}) {
	const { t } = useI18n();
	const [model, setModel] = useState<LlmVirtualModel>(props.initial);
	const strategy: VirtualRoutingStrategy | undefined = model.routing.conditional
		? 'conditional'
		: model.routing.failover
			? 'failover'
			: model.routing.weighted
				? 'weighted'
				: undefined;
	const weightedTargets = model.routing.weighted?.targets ?? [];
	const failoverTargets = model.routing.failover?.targets ?? [];
	const conditionalTargets = model.routing.conditional?.targets ?? [];
	const targetOptions = modelTargetOptions(props.baseModels, props.providers);
	// Weighted and conditional targets may point at other virtual models; failover targets may not.
	const nestedVirtualModels = props.virtualModels
		.map(virtualModel => virtualModel.name)
		.filter(name => name !== model.name && name !== props.previousName);
	const nestedTargetOptions = [
		...targetOptions,
		...nestedVirtualModels.map(name => ({
			value: name,
			label: name,
			icon: <GitBranch size={16} />,
			searchText: t('virtual.editor.searchText', '{name} virtual model', { name })
		}))
	];
	const merged = useMergedEdits(
		props.previousName ? props.initial : undefined,
		cleanEmpty(model) as LlmVirtualModel | undefined,
		['$defs', 'LocalLLMVirtualModel']
	);
	const preview = merged.value;
	const activeTargets =
		strategy === 'weighted'
			? weightedTargets
			: strategy === 'failover'
				? failoverTargets
				: conditionalTargets;
	const hasInvalidTarget = activeTargets.some(
		target =>
			!target.model.trim() ||
			((strategy === 'failover' || !nestedVirtualModels.includes(target.model)) &&
				isIncompleteWildcardTarget(target.model, props.baseModels))
	);
	const hasInvalidConditionalFallback =
		strategy === 'conditional' &&
		conditionalTargets.some(
			(target, index) => !target.when?.trim() && index !== conditionalTargets.length - 1
		);
	const failoverGroups = failoverTargetGroups(failoverTargets);
	const weightedRows = useRowKeys(weightedTargets.length);
	const failoverRows = useRowKeys(failoverGroups.length);
	const conditionalRows = useRowKeys(conditionalTargets.length);
	const defaultTarget = defaultVirtualTargetModel(props.baseModels);
	const saveDisabled =
		props.saving ||
		(strategy !== undefined &&
			(activeTargets.length === 0 || hasInvalidTarget || hasInvalidConditionalFallback));
	const [initialDraft] = useState(() => JSON.stringify(model));

	function setStrategy(next: VirtualRoutingStrategy) {
		if (next === 'weighted') {
			setModel(current => ({
				...current,
				routing: {
					weighted: {
						targets: current.routing.weighted?.targets?.length
							? current.routing.weighted.targets
							: [{ model: defaultTarget, weight: 1 }]
					}
				}
			}));
			return;
		}
		if (next === 'conditional') {
			setModel(current => ({
				...current,
				routing: {
					conditional: {
						targets: current.routing.conditional?.targets?.length
							? current.routing.conditional.targets
							: [
									{
										when: 'json(request.body).route == "default"',
										model: defaultTarget
									},
									{ model: defaultTarget }
								]
					}
				}
			}));
			return;
		}
		setModel(current => ({
			...current,
			routing: {
				failover: {
					targets: current.routing.failover?.targets?.length
						? current.routing.failover.targets
						: [{ model: defaultTarget, priority: 0 }]
				}
			}
		}));
	}

	function updateWeighted(
		index: number,
		patch: Partial<NonNullable<LlmVirtualModel['routing']['weighted']>['targets'][number]>
	) {
		setModel(current => {
			const targets = [...(current.routing.weighted?.targets ?? [])];
			targets[index] = { ...targets[index], ...patch };
			return { ...current, routing: { weighted: { targets } } };
		});
	}

	function updateFailoverGroups(groups: FailoverVirtualTarget[][]) {
		setModel(current => ({
			...current,
			routing: {
				failover: {
					targets: groups.flatMap((group, priority) =>
						group.map(target => ({ ...target, priority }))
					)
				}
			}
		}));
	}

	function updateConditional(index: number, patch: Partial<ConditionalVirtualTarget>) {
		setModel(current => {
			const targets = [...(current.routing.conditional?.targets ?? [])];
			targets[index] = cleanEmpty({
				...targets[index],
				...patch
			}) as ConditionalVirtualTarget;
			return { ...current, routing: { conditional: { targets } } };
		});
	}

	return (
		<Drawer
			title={
				props.previousName
					? t('virtual.editor.editTitle', 'Edit virtual model')
					: t('virtual.editor.addTitle', 'Add virtual model')
			}
			onClose={props.onCancel}
			dirty={JSON.stringify(model) !== initialDraft}
			saving={props.saving}
			error={props.saveError}
			raw={{
				schemaPath: ['$defs', 'LocalLLMVirtualModel'],
				value: () => preview ?? model,
				onChange: value => {
					setModel(value as LlmVirtualModel);
					merged.reset(value);
				},
				empty: makeEmptyVirtualModel(defaultTarget)
			}}
			footer={requestClose => (
				<ConfigDiffSaveActions
					allowHybridWrite={props.databaseBacked}
					resourceDiff={{
						original: props.previousName ? props.initial : {},
						modified: preview ?? {}
					}}
					diffTitle={t('virtual.editor.diffTitle', 'Virtual model resource diff')}
					saveLabel={t('virtual.editor.saveLabel', 'Save virtual model')}
					saving={props.saving}
					saveDisabled={saveDisabled}
					onCancel={requestClose}
					onSave={() => props.onSave(preview ?? model, props.previousName)}
				/>
			)}
		>
			{strategy ? null : (
				<UnsupportedInForm
					supports={t('virtual.editor.unsupported', 'weighted, failover, and conditional routing')}
				/>
			)}
			<LostFieldsWarning lost={merged.lost} />
			<Field
				label={t('virtual.editor.name', 'Virtual model name')}
				path="name"
				tooltip={props.help.field<LlmVirtualModel>('LocalLLMVirtualModel', 'name')}
			>
				<Input
					value={model.name}
					onChange={event => setModel({ ...model, name: event.target.value })}
					placeholder="resilient"
				/>
			</Field>

			<FieldGroup
				label={t('virtual.editor.routingStrategy', 'Routing strategy')}
				tooltip={props.help.field<LlmVirtualModel>('LocalLLMVirtualModel', 'routing')}
			>
				<SegmentedControl<VirtualRoutingStrategy | ''>
					ariaLabel={t('virtual.editor.routingStrategy', 'Routing strategy')}
					value={strategy ?? ''}
					options={[
						{ value: 'weighted', label: t('virtual.editor.strategyWeighted', 'Weighted') },
						{ value: 'failover', label: t('virtual.editor.strategyFailover', 'Failover') },
						{ value: 'conditional', label: t('virtual.editor.strategyConditional', 'Conditional') }
					]}
					onChange={next => next && setStrategy(next)}
				/>
			</FieldGroup>

			{strategy === 'weighted' ? (
				<FieldGroup
					label={t('virtual.weighted.targets', 'Weighted targets')}
					tooltip={props.help.field<LocalLLMWeightedRouting>('LocalLLMWeightedRouting', 'targets')}
				>
					<div className="target-list">
						{weightedTargets.map((target, index) => (
							<div className="target-row weighted" key={weightedRows.keys[index]}>
								<VirtualTargetSelector
									label={t('virtual.weighted.model', 'Model')}
									targetModel={target.model}
									baseModels={props.baseModels}
									virtualModels={nestedVirtualModels}
									options={nestedTargetOptions}
									providers={props.providers}
									onChange={value => updateWeighted(index, { model: value })}
								/>
								<div className="target-field">
									<span className="target-label">{t('virtual.weighted.weight', 'Weight')}</span>
									<InputNumber
										aria-label={t('virtual.weighted.weight', 'Weight')}
										value={target.weight ?? 1}
										onChange={weight => updateWeighted(index, { weight: weight || 1 })}
										min={1}
									/>
								</div>
								<Button
									danger
									aria-label={t('virtual.weighted.removeTarget', 'Remove target')}
									onClick={() => {
										weightedRows.remove(index);
										setModel(current => ({
											...current,
											routing: {
												weighted: {
													targets: (current.routing.weighted?.targets ?? []).filter(
														(_, itemIndex) => itemIndex !== index
													)
												}
											}
										}));
									}}
									icon={<Trash2 size={16} />}
								/>
							</div>
						))}
					</div>
					<Button
						icon={<Plus size={16} />}
						onClick={() =>
							setModel(current => ({
								...current,
								routing: {
									weighted: {
										targets: [
											...(current.routing.weighted?.targets ?? []),
											{ model: defaultTarget, weight: 1 }
										]
									}
								}
							}))
						}
					>
						{t('virtual.weighted.addTarget', 'Add target')}
					</Button>
				</FieldGroup>
			) : strategy === 'failover' ? (
				<FieldGroup
					label={t('virtual.failover.targets', 'Failover targets')}
					tooltip={props.help.field<LocalLLMFailoverRouting>('LocalLLMFailoverRouting', 'targets')}
				>
					<div className="failover-group-list">
						{failoverGroups.map((group, groupIndex) => (
							<FailoverGroupCard
								key={failoverRows.keys[groupIndex]}
								group={group}
								groupIndex={groupIndex}
								baseModels={props.baseModels}
								options={targetOptions}
								providers={props.providers}
								defaultTarget={defaultTarget}
								onChange={next =>
									updateFailoverGroups(
										failoverGroups.map((item, itemIndex) =>
											itemIndex === groupIndex ? next : item
										)
									)
								}
								onRemove={() => {
									failoverRows.remove(groupIndex);
									updateFailoverGroups(
										failoverGroups.filter((_, itemIndex) => itemIndex !== groupIndex)
									);
								}}
							/>
						))}
					</div>
					<Button
						icon={<Plus size={16} />}
						onClick={() =>
							updateFailoverGroups([
								...failoverGroups,
								[{ model: defaultTarget, priority: failoverGroups.length }]
							])
						}
					>
						{t('virtual.failover.addFallbackGroup', 'Add fallback group')}
					</Button>
				</FieldGroup>
			) : (
				<FieldGroup
					label={t('virtual.conditional.targets', 'Conditional targets')}
					tooltip={props.help.field<LocalLLMConditionalRouting>(
						'LocalLLMConditionalRouting',
						'targets'
					)}
				>
					<div className="target-list">
						{conditionalTargets.map((target, index) => {
							const isFallback = !target.when?.trim();
							return (
								<div className="conditional-target-card" key={conditionalRows.keys[index]}>
									<div className="match-card-header">
										<strong>
											{isFallback
												? t('virtual.conditional.fallback', 'Fallback')
												: t('virtual.conditional.rule', 'Rule {index}', { index: index + 1 })}
										</strong>
										<Tooltip content={t('virtual.conditional.removeRule', 'Remove rule')}>
											<Button
												danger
												aria-label={t(
													'virtual.conditional.removeTarget',
													'Remove conditional target'
												)}
												onClick={() => {
													conditionalRows.remove(index);
													setModel(current => ({
														...current,
														routing: {
															conditional: {
																targets: (current.routing.conditional?.targets ?? []).filter(
																	(_, itemIndex) => itemIndex !== index
																)
															}
														}
													}));
												}}
												icon={<Trash2 size={15} />}
											/>
										</Tooltip>
									</div>
									<div className="conditional-target-body">
										<FieldGroup
											label={t('virtual.conditional.condition', 'Condition')}
											tooltip={props.help.field<LocalLLMConditionalTarget>(
												'LocalLLMConditionalTarget',
												'when'
											)}
										>
											<MiniMonacoEditor
												language="cel"
												value={target.when ?? ''}
												onChange={value =>
													updateConditional(index, {
														when: value.trim() ? value : undefined
													})
												}
												placeholder={
													index === conditionalTargets.length - 1
														? t(
																'virtual.conditional.conditionFallbackPlaceholder',
																'Blank final condition means fallback'
															)
														: 'json(request.body).route == "code"'
												}
											/>
										</FieldGroup>
										<VirtualTargetSelector
											label={t('virtual.conditional.targetModel', 'Target model')}
											targetModel={target.model}
											baseModels={props.baseModels}
											virtualModels={nestedVirtualModels}
											options={nestedTargetOptions}
											providers={props.providers}
											onChange={value => updateConditional(index, { model: value })}
										/>
									</div>
								</div>
							);
						})}
					</div>
					{hasInvalidConditionalFallback ? (
						<StatusBanner
							state="warn"
							title={t(
								'virtual.conditional.onlyFinalCanOmit',
								'Only the final conditional target can omit a condition.'
							)}
						/>
					) : null}
					<div className="button-row">
						<Button
							icon={<Plus size={16} />}
							onClick={() =>
								setModel(current => ({
									...current,
									routing: {
										conditional: {
											targets: [
												...(current.routing.conditional?.targets ?? []),
												{
													when: 'json(request.body).route == "code"',
													model: defaultTarget
												}
											]
										}
									}
								}))
							}
						>
							{t('virtual.conditional.addRule', 'Add rule')}
						</Button>
						<Button
							icon={<Plus size={16} />}
							onClick={() => {
								for (let index = conditionalTargets.length - 1; index >= 0; index--) {
									if (!conditionalTargets[index].when?.trim()) conditionalRows.remove(index);
								}
								setModel(current => ({
									...current,
									routing: {
										conditional: {
											targets: [
												...(current.routing.conditional?.targets ?? []).filter(target =>
													target.when?.trim()
												),
												{ model: defaultTarget }
											]
										}
									}
								}));
							}}
						>
							{t('virtual.conditional.addFallback', 'Add fallback')}
						</Button>
					</div>
				</FieldGroup>
			)}
		</Drawer>
	);
}

function FailoverGroupCard(props: {
	group: FailoverVirtualTarget[];
	groupIndex: number;
	baseModels: LlmModel[];
	options: ReturnType<typeof modelTargetOptions>;
	providers: LlmProvider[];
	defaultTarget: string;
	onChange: (group: FailoverVirtualTarget[]) => void;
	onRemove: () => void;
}) {
	const { t } = useI18n();
	const rows = useRowKeys(props.group.length);
	return (
		<section className="match-card">
			<div className="match-card-header">
				<strong>
					{props.groupIndex === 0
						? t('virtual.failover.firstAttempt', 'First attempt')
						: t('virtual.failover.group', 'Fallback group {index}', {
								index: props.groupIndex + 1
							})}
				</strong>
				<Tooltip content={t('virtual.failover.removeGroup', 'Remove group')}>
					<Button
						danger
						aria-label={t('virtual.failover.removeGroupNamed', 'Remove failover group {index}', {
							index: props.groupIndex + 1
						})}
						onClick={props.onRemove}
						icon={<Trash2 size={15} />}
					/>
				</Tooltip>
			</div>
			<div className="match-card-body">
				<div className="target-list">
					{props.group.map((target, targetIndex) => (
						<div className="target-row failover" key={rows.keys[targetIndex]}>
							<VirtualTargetSelector
								label={t('virtual.weighted.model', 'Model')}
								targetModel={target.model}
								baseModels={props.baseModels}
								options={props.options}
								providers={props.providers}
								onChange={value =>
									props.onChange(
										props.group.map((groupTarget, groupTargetIndex) =>
											groupTargetIndex === targetIndex
												? { ...groupTarget, model: value }
												: groupTarget
										)
									)
								}
							/>
							<Button
								danger
								aria-label={t('virtual.weighted.removeTarget', 'Remove target')}
								onClick={() => {
									// A group without targets is removed.
									if (props.group.length === 1) {
										props.onRemove();
										return;
									}
									rows.remove(targetIndex);
									props.onChange(
										props.group.filter((_, groupTargetIndex) => groupTargetIndex !== targetIndex)
									);
								}}
								icon={<Trash2 size={16} />}
							/>
						</div>
					))}
				</div>
				<Button
					size="small"
					icon={<Plus size={16} />}
					onClick={() =>
						props.onChange([
							...props.group,
							{ model: props.defaultTarget, priority: props.groupIndex }
						])
					}
				>
					{t('virtual.failover.addTarget', 'Add target')}
				</Button>
			</div>
		</section>
	);
}

function VirtualTargetSelector(props: {
	label: string;
	targetModel: string;
	baseModels: LlmModel[];
	virtualModels?: string[];
	options: Array<{
		value: string;
		label: ReactNode;
		icon?: ReactNode;
		searchText?: string;
	}>;
	providers: LlmProvider[];
	onChange: (model: string) => void;
}) {
	const { t } = useI18n();
	const isVirtualTarget = props.virtualModels?.includes(props.targetModel) ?? false;
	const selectedModelName = isVirtualTarget
		? props.targetModel
		: selectedConfiguredModelName(props.targetModel, props.baseModels);
	const selectedModel = isVirtualTarget
		? undefined
		: props.baseModels.find(model => model.name === selectedModelName);
	const provider = selectedModel
		? catalogProviderName(selectedModel.provider, props.providers)
		: null;

	return (
		<div className="target-field">
			<span className="target-label">{props.label}</span>
			<Dropdown
				ariaLabel={props.label}
				value={selectedModelName}
				searchable
				options={props.options}
				placeholder={t('virtual.selector.noConfiguredModels', 'No configured models')}
				onChange={value => props.onChange(concreteModelName(value, ''))}
			/>
			{selectedModel && isWildcardModelName(selectedModel.name) ? (
				<WildcardModelSelector
					ariaLabel={t('virtual.selector.specificModel', 'Specific model')}
					model={selectedModel}
					value={props.targetModel}
					provider={provider}
					onChange={props.onChange}
					placeholder="claude-haiku-4-5"
				/>
			) : null}
		</div>
	);
}

function ProviderBadge(props: { provider: ProviderName }) {
	return (
		<Tag className="provider-badge" icon={<ProviderIcon provider={props.provider} />}>
			{providerDisplayName(props.provider)}
		</Tag>
	);
}

function ModelProviderBadge(props: { model: LlmModel; providers: LlmProvider[] }) {
	const { t } = useI18n();
	const reference = providerReferenceName(props.model.provider);
	if (reference) {
		const shared = props.providers.find(provider => provider.name === reference);
		const provider = shared ? providerLabel(shared.provider) : 'custom';
		return (
			<TagLink
				className="provider-badge badge-link"
				icon={<ProviderIcon provider={provider as ProviderName} />}
				to="/llm/providers"
				search={{ provider: reference }}
			>
				{reference} <span className="muted">{t('models.badge.reference', 'reference')}</span>
			</TagLink>
		);
	}
	return <ProviderBadge provider={providerLabel(props.model.provider) as ProviderName} />;
}

function ModelPolicyState(props: { model: LlmModel; warnings: number }) {
	const { t } = useI18n();
	const policies = [
		props.model.defaults && Object.keys(props.model.defaults).length ? 'defaults' : null,
		props.model.overrides && Object.keys(props.model.overrides).length ? 'overrides' : null,
		props.model.transformation && Object.keys(props.model.transformation).length
			? 'transformation'
			: null,
		props.model.finalTransformation && Object.keys(props.model.finalTransformation).length
			? 'finalTransformation'
			: null,
		props.model.requestHeaders ? 'requestHeaders' : null,
		props.model.responseHeaders ? 'responseHeaders' : null,
		props.model.health ? 'health' : null,
		props.model.authorization ? 'authorization' : null,
		props.model.promptCaching ? 'promptCaching' : null
	].filter(Boolean);
	if (props.warnings > 0)
		return (
			<Tag color="warning">
				{t('models.policyState.warnings', '{count} warnings', { count: props.warnings })}
			</Tag>
		);
	if (props.model.auth)
		return <Tag>{t('models.policyState.customAuth', 'Custom auth detected')}</Tag>;
	if (policies.length > 0)
		return (
			<Tag color="success">
				{policies.length === 1
					? t('models.policyState.policy', '{count} policy', { count: policies.length })
					: t('models.policyState.policies', '{count} policies', { count: policies.length })}
			</Tag>
		);
	return <Tag>{t('models.policyState.none', 'none')}</Tag>;
}

function parseOptionalYamlMapping(text: string, t: I18nValue['t']) {
	const trimmed = text.trim();
	if (!trimmed || trimmed === '{}') return null;
	const parsed = parseYamlText(trimmed);
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		throw new Error(t('models.policies.expectedMapping', 'Expected a YAML mapping.'));
	}
	return parsed as Record<string, unknown>;
}

function optionalMappingYamlText(value: Record<string, unknown> | null | undefined) {
	return value && Object.keys(value).length ? toYamlText(value) : '';
}

function modelConfigForDisplay(model: LlmModel | undefined) {
	if (!model) return {};
	const { id: _id, ...config } = model;
	return config;
}

function initialUpstreamMode(model: LlmModel): UpstreamModelMode {
	if (model.params?.model) return 'explicit';
	const expression = model.transformation?.model;
	if (expression && expression === stripPrefixExpression(stripPrefixCandidate(model.name)))
		return 'strip';
	if (expression) return 'custom';
	return 'incoming';
}

function stripPrefixCandidate(name: string) {
	const slash = name.indexOf('/');
	if (slash < 0) return null;
	return name.slice(0, slash + 1);
}

function stripPrefixExpression(prefix: string | null) {
	if (!prefix) return null;
	return `llmRequest.model.stripPrefix("${prefix}")`;
}

function defaultIncomingModelMatch(provider: LlmModel['provider']) {
	const providerName = providerReferenceName(provider) ?? providerLabel(provider);
	return `${providerName === 'openAI' ? 'openai' : providerName || 'model'}/*`;
}

function applyUpstreamMode(
	model: LlmModel,
	mode: UpstreamModelMode,
	explicitModel: string,
	customModelExpression: string
): LlmModel {
	const next: LlmModel = structuredClone(model);
	next.name = next.name.trim();
	explicitModel = explicitModel.trim();
	const transformation = { ...(next.transformation ?? {}) };
	delete transformation.model;
	const prefixExpression = stripPrefixExpression(stripPrefixCandidate(next.name));

	if (mode === 'strip' && prefixExpression) {
		transformation.model = prefixExpression;
	} else if (mode === 'custom' && customModelExpression.trim()) {
		transformation.model = customModelExpression.trim();
	}

	next.transformation = Object.keys(transformation).length ? transformation : null;

	if (providerReferenceName(next.provider)) {
		next.params = mode === 'explicit' && explicitModel ? { model: explicitModel } : undefined;
		return next;
	}
	next.params = { ...(next.params ?? {}) };

	if (mode === 'explicit') {
		next.params.model = explicitModel || null;
	} else {
		next.params.model = null;
	}

	return next;
}

function expressionMap(value: LlmModel['transformation']): Record<string, string> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
	return Object.fromEntries(
		Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
	);
}

function authorizationSummary(value: AuthorizationDraft | null | undefined, t: I18nValue['t']) {
	const rules = Array.isArray(value?.rules) ? value.rules : [];
	if (!rules.length)
		return t('models.policies.summary.noRules', 'No authorization rules configured');
	return rules.length === 1
		? t('models.policies.summary.oneRule', '{count} rule configured', { count: rules.length })
		: t('models.policies.summary.rules', '{count} rules configured', { count: rules.length });
}
