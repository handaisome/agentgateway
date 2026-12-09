import { Button, Checkbox, Input, InputNumber, Table, Tag } from 'antd';
import {
	Bot,
	Check,
	CircleDollarSign,
	Eye,
	EyeOff,
	KeyRound,
	Pencil,
	Plus,
	SlidersHorizontal,
	Tags,
	Trash2,
	X
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import type { BudgetStatus, BudgetStatusResponse } from '@/api/budgetsApi';
import { ConfigDiffSaveActions } from '@/components/ConfigDiffDrawer';
import { CopyButton } from '@/components/CopyButton';
import { LostFieldsWarning, useMergedEdits, useRowKeys } from '@/components/EditorContracts';
import { EnumSelector } from '@/components/EnumSelector';
import {
	ConfirmDialog,
	Drawer,
	Dropdown,
	EmptyState,
	Field,
	FieldGroup,
	formatNumber,
	formatRelativeTime,
	PageHeader,
	Panel,
	SegmentedControl,
	StatusBanner,
	Tooltip
} from '@/components/Primitives';
import { getApiKeyPolicy, upsertVirtualKey } from '@/config';
import { contentKeys } from '@/contentKeys';
import { hasKeyValue, keyDisplay, keyHintMetadata, keyValue } from '@/credentialDisplay';
import { useStickyQueryParam } from '@/drawerRouteState';
import {
	useBudgetStatus,
	useConfigResourcesByKind,
	useDeleteConfigResource,
	useRawGatewayConfig,
	useRuntimeInfo,
	useUpsertConfigResource,
	useUpsertPolicyResource
} from '@/hooks';
import { useI18n } from '@/i18n';
import {
	authorizationLocationFrom,
	authorizationLocationToValue,
	CredentialLocationSetting
} from '@/policies/AuthorizationLocation';
import { ListEditor } from '@/policies/ListEditor';
import { KeyValueEditor } from '@/policies/PolicyFormControls';
import { AdvancedSettingRow, CollapsiblePolicySection } from '@/policies/PolicyLayout';
import { type SchemaHelp, useSchemaHelp } from '@/schemaHelp';
import type { GatewayConfig, LlmApiKeyPolicy, VirtualApiKey, VirtualApiKeyBudget } from '@/types';

const managedMetadataPrefix = 'agentgateway.dev/';
const apiKeyIdMetadata = 'agentgateway.dev/id';
const keyHashSupported = Boolean(globalThis.crypto?.subtle);

export function KeysPage() {
	const { t } = useI18n();
	const runtime = useRuntimeInfo();
	const hybrid = runtime.data?.ui.configStoreMode === 'hybrid';
	const keyQuery = useConfigResourcesByKind('llm.apiKey');
	const policyQuery = useConfigResourcesByKind('llm.policy');
	const modelQuery = useConfigResourcesByKind('llm.model');
	const virtualModelQuery = useConfigResourcesByKind('llm.virtualModel');
	const keyResources = useMemo(() => keyQuery.data?.resources ?? [], [keyQuery.data]);
	const keys = useMemo(() => keyResources.map(resource => resource.value), [keyResources]);
	const modelSuggestions = useMemo(
		() =>
			[...(modelQuery.data?.resources ?? []), ...(virtualModelQuery.data?.resources ?? [])]
				.map(resource => resource.value.name)
				.filter((name): name is string => typeof name === 'string'),
		[modelQuery.data, virtualModelQuery.data]
	);
	const policyResource = policyQuery.data?.resources.find(resource => resource.id === 'apiKey');
	const isLoading = runtime.isLoading || keyQuery.isLoading || policyQuery.isLoading;
	const error = runtime.error ?? keyQuery.error ?? policyQuery.error;
	const forbidden = keyQuery.forbidden || policyQuery.forbidden;
	const upsertResource = useUpsertConfigResource();
	const upsertPolicy = useUpsertPolicyResource();
	const deleteResource = useDeleteConfigResource();
	const budgetStatus = useBudgetStatus({
		enabled: keys.some(key => key.budgets?.length)
	});
	const help = useSchemaHelp();
	const policy = (policyResource?.value ?? null) as LlmApiKeyPolicy | null;
	const filePolicyOwned = policyResource?.source === 'file';
	const policyReadOnly = hybrid && filePolicyOwned;
	const [editing, setEditing] = useState<{
		previousKey?: string;
		key: VirtualApiKey;
	} | null>(null);
	const [deleteKey, setDeleteKey] = useState<VirtualApiKey | null>(null);
	const [createdKey, setCreatedKey] = useState<string | null>(null);
	const [disablePolicyOpen, setDisablePolicyOpen] = useState(false);
	const [keyDrawer, setKeyDrawer] = useStickyQueryParam('key');
	const linkedKey = linkedVirtualKey(keyDrawer, keys);
	const activeEditing =
		editing ??
		(keyDrawer === 'new' && policy
			? { key: newVirtualKey() }
			: linkedKey
				? { previousKey: keyValue(linkedKey), key: structuredClone(linkedKey) }
				: null);
	const advancedOpen = keyDrawer === 'settings';
	const saving = upsertResource.isPending || upsertPolicy.isPending || deleteResource.isPending;
	const saveError =
		upsertResource.error?.message ??
		upsertPolicy.error?.message ??
		deleteResource.error?.message ??
		null;
	const unavailable = isLoading || Boolean(error) || forbidden;
	const keyEditorOpen = Boolean(activeEditing) || advancedOpen;
	const fileOwnedEditing = activeEditing
		? !hybrid || (Boolean(activeEditing.previousKey) && !databaseKeyId(activeEditing.key))
		: advancedOpen && !(hybrid && !filePolicyOwned);
	const diffConfig = useRawGatewayConfig({ enabled: keyEditorOpen && fileOwnedEditing });

	function keyResource(key: VirtualApiKey) {
		return keyResources.find(resource => keyValue(resource.value) === keyValue(key));
	}

	function databaseKeyId(key: VirtualApiKey) {
		const resource = keyResource(key);
		return hybrid && resource?.source === 'database' ? resource.id : undefined;
	}

	function saveKey(key: VirtualApiKey, previousKey?: string, createdRawKey?: string) {
		const previous = previousKey ? keys.find(item => keyValue(item) === previousKey) : undefined;
		const previousId = previous ? keyResource(previous)?.id : undefined;
		const value = structuredClone(key);
		if (value.metadata && typeof value.metadata === 'object') {
			value.metadata = withoutServerMetadata(metadataObject(value.metadata));
		}
		upsertResource.mutate(
			{ kind: 'llm.apiKey', value, previousId },
			{
				onSuccess: response => {
					closeKeyDrawer();
					// A key generated by the gateway is returned once, alongside its hash.
					const saved = response.resources[0]?.value as VirtualApiKey | undefined;
					const generated =
						saved && hasKeyValue(saved) && 'keyHash' in saved ? saved.key : undefined;
					const created = createdRawKey ?? generated;
					if (created) setCreatedKey(created);
				}
			}
		);
	}

	function removeKey(key: VirtualApiKey) {
		const id = keyResource(key)?.id;
		if (!id) return;
		deleteResource.mutate(
			{ kind: 'llm.apiKey', id },
			{
				onSuccess: () => setDeleteKey(null)
			}
		);
	}

	function openNewKey() {
		setEditing(null);
		setKeyDrawer('new');
	}

	function openEditKey(key: VirtualApiKey, index: number) {
		setEditing(null);
		setKeyDrawer(virtualKeyUrlRef(key, index));
	}

	function closeKeyDrawer() {
		setEditing(null);
		setKeyDrawer(null, 'replace');
	}

	function disablePolicy() {
		if (policyReadOnly) return;
		const onSuccess = () => {
			setDisablePolicyOpen(false);
			closeKeyDrawer();
		};
		deleteResource.mutate({ kind: 'llm.policy', id: 'apiKey' }, { onSuccess });
	}

	return (
		<div className="page-stack">
			<PageHeader
				title={t('keys.page.title', 'Virtual API Keys')}
				description={t(
					'keys.page.description',
					'Issue API keys that callers use to authenticate to the gateway.'
				)}
				actions={
					<div className="button-row">
						{policy ? (
							<>
								<Button
									icon={<SlidersHorizontal size={16} />}
									disabled={unavailable || saving}
									onClick={() => setKeyDrawer('settings')}
								>
									{t('keys.page.settings', 'Settings')}
								</Button>
								<Button
									type="primary"
									icon={<Plus size={16} />}
									disabled={unavailable || saving}
									onClick={openNewKey}
								>
									{t('keys.page.newKey', 'New key')}
								</Button>
							</>
						) : (
							<Button
								type="primary"
								icon={<KeyRound size={16} />}
								disabled={unavailable || saving}
								onClick={() => setKeyDrawer('settings')}
							>
								{t('keys.page.enableAuth', 'Enable API key auth')}
							</Button>
						)}
					</div>
				}
			/>

			{saveError && !activeEditing && !advancedOpen ? (
				<StatusBanner state="bad" title={t('keys.status.saveFailed', 'Save failed')}>
					{saveError}
				</StatusBanner>
			) : null}
			{policy && (policy.mode ?? 'optional') !== 'strict' ? (
				<StatusBanner
					state="warn"
					title={t('keys.status.policyMode', 'Policy mode is {mode}', {
						mode: modeLabel(t, policy.mode ?? 'optional')
					})}
				>
					{t('keys.status.useStrict', 'Use strict mode when keys should be mandatory.')}
				</StatusBanner>
			) : null}

			<Panel>
				{isLoading ? (
					<StatusBanner state="loading" title={t('keys.status.loading', 'Loading keys')} />
				) : error ? (
					<StatusBanner
						state="bad"
						title={t('keys.status.apiUnavailable', 'Configuration API unavailable')}
					>
						{error.message}
					</StatusBanner>
				) : forbidden ? (
					<StatusBanner state="warn" title={t('keys.status.hidden', 'Keys are hidden')}>
						{t(
							'keys.status.hiddenBody',
							'Your access does not include viewing virtual API keys and their policy.'
						)}
					</StatusBanner>
				) : !policy ? (
					<EmptyState
						title={t('keys.empty.authDisabledTitle', 'API key authentication is disabled')}
						description={t(
							'keys.empty.authDisabledDescription',
							'Enable API key authentication before provisioning virtual keys.'
						)}
						action={
							<Button
								type="primary"
								icon={<KeyRound size={16} />}
								disabled={saving}
								onClick={() => setKeyDrawer('settings')}
							>
								{t('keys.page.enableAuth', 'Enable API key auth')}
							</Button>
						}
					/>
				) : keys.length === 0 ? (
					<EmptyState
						title={t('keys.empty.noKeysTitle', 'No virtual API keys')}
						description={t(
							'keys.empty.noKeysDescription',
							'Create a key so callers can authenticate without exposing provider credentials.'
						)}
						action={
							<div className="button-row">
								<Tooltip
									content={
										policyReadOnly
											? t(
													'keys.policy.fileOwnedMessage',
													'This API key policy is file-owned and cannot be modified in hybrid mode.'
												)
											: t('keys.policy.disableTooltip', 'Disable API key policy')
									}
								>
									<Button
										danger
										icon={<X size={16} />}
										disabled={saving || policyReadOnly}
										onClick={() => setDisablePolicyOpen(true)}
									>
										{t('keys.policy.disable', 'Disable API Key Policy')}
									</Button>
								</Tooltip>
								<Button
									type="primary"
									icon={<Plus size={16} />}
									disabled={saving}
									onClick={openNewKey}
								>
									{t('keys.page.newKey', 'New key')}
								</Button>
							</div>
						}
					/>
				) : (
					<Table<VirtualApiKey>
						rowKey={item => keyValue(item)}
						dataSource={keys}
						tableLayout="fixed"
						size="middle"
						scroll={{ x: 980 }}
						pagination={false}
						columns={[
							{
								title: t('keys.table.name', 'Name'),
								key: 'name',
								width: '12%',
								className: 'strong key-name-cell',
								render: (_, item) =>
									keyName(item) || (
										<span className="muted">{t('keys.table.unnamed', 'Unnamed key')}</span>
									)
							},
							{
								title: t('keys.table.key', 'Key'),
								key: 'key',
								width: '27%',
								className: 'key-cell',
								render: (_, item) => <VirtualKeyValue apiKey={item} />
							},
							{
								title: t('keys.table.models', 'Models'),
								key: 'models',
								width: '11%',
								render: (_, item) => <AllowedModelsSummary value={item.allowedModels} />
							},
							{
								title: t('keys.table.metadata', 'Metadata'),
								key: 'metadata',
								width: '13%',
								render: (_, item) => <MetadataSummary value={item.metadata} />
							},
							{
								title: t('keys.table.budgets', 'Budgets'),
								key: 'budgets',
								width: '21%',
								render: (_, item) => (
									<BudgetSummary
										apiKeyName={keyName(item)}
										value={item.budgets}
										status={budgetStatus.data}
									/>
								)
							},
							{
								key: 'actions',
								width: '16%',
								align: 'right',
								onHeaderCell: () => ({ 'aria-label': t('keys.table.actions', 'Actions') }),
								render: (_, item) => (
									<div className="row-actions">
										<Tooltip content={t('keys.row.editKey', 'Edit key')}>
											<Button
												className="table-action"
												size="small"
												aria-label={t('keys.row.editKey', 'Edit key')}
												icon={<Pencil size={14} />}
												onClick={() => openEditKey(item, keys.indexOf(item))}
											>
												{t('keys.row.edit', 'Edit')}
											</Button>
										</Tooltip>
										<Tooltip
											content={
												hybrid && !databaseKeyId(item)
													? t(
															'keys.row.fileOwnedCannotDelete',
															'File-owned keys cannot be deleted here'
														)
													: t('keys.row.deleteKey', 'Delete key')
											}
										>
											<Button
												className="table-action danger"
												size="small"
												aria-label={t('keys.row.deleteKey', 'Delete key')}
												icon={<Trash2 size={14} />}
												disabled={saving || (hybrid && !databaseKeyId(item))}
												onClick={() => setDeleteKey(item)}
											>
												{t('keys.row.delete', 'Delete')}
											</Button>
										</Tooltip>
									</div>
								)
							}
						]}
					/>
				)}
			</Panel>

			{activeEditing ? (
				<KeyEditor
					key={activeEditing.previousKey ?? 'new'}
					initial={activeEditing.key}
					config={diffConfig.data}
					databaseConfigured={Boolean(runtime.data?.config?.database)}
					modelSuggestions={modelSuggestions}
					previousKey={activeEditing.previousKey}
					help={help}
					existingKeys={keys}
					databaseBacked={
						hybrid && (!activeEditing.previousKey || Boolean(databaseKeyId(activeEditing.key)))
					}
					saving={saving}
					saveError={saveError}
					onCancel={closeKeyDrawer}
					onSave={saveKey}
				/>
			) : null}
			{deleteKey ? (
				<ConfirmDialog
					title={t('keys.delete.title', 'Delete virtual API key?')}
					destructive
					confirmLabel={t('keys.delete.label', 'Delete key')}
					confirmDisabled={saving}
					onCancel={() => setDeleteKey(null)}
					onConfirm={() => {
						removeKey(deleteKey);
					}}
				>
					<p>
						{t('keys.delete.bodyPrefix', 'Delete')}{' '}
						<strong>{virtualKeyDeleteLabel(deleteKey)}</strong>
						{t('keys.delete.bodySuffix', '? This cannot be undone.')}
					</p>
				</ConfirmDialog>
			) : null}
			{createdKey ? (
				<ConfirmDialog
					title={t('keys.created.title', 'Copy your new API key')}
					confirmLabel={t('keys.created.done', 'Done')}
					cancelLabel={null}
					onCancel={() => {}}
					onConfirm={() => setCreatedKey(null)}
				>
					<p>{t('keys.created.body', 'This key will not be shown again. Copy it now.')}</p>
					<VirtualKeyValue apiKey={{ key: createdKey }} revealed />
				</ConfirmDialog>
			) : null}
			{disablePolicyOpen ? (
				<ConfirmDialog
					title={t('keys.disablePolicy.title', 'Disable API key policy?')}
					destructive
					confirmLabel={t('keys.policy.disable', 'Disable API Key Policy')}
					confirmDisabled={saving}
					onCancel={() => setDisablePolicyOpen(false)}
					onConfirm={disablePolicy}
				>
					<p>
						{t(
							'keys.disablePolicy.body',
							'Disable virtual API key validation? Requests will no longer be validated against virtual API keys.'
						)}
					</p>
				</ConfirmDialog>
			) : null}
			{advancedOpen && !unavailable ? (
				<AdvancedSettingsDrawer
					config={diffConfig.data}
					policy={policy}
					databaseBacked={hybrid && !filePolicyOwned}
					readOnly={policyReadOnly}
					keyCount={keys.length}
					help={help}
					saving={saving}
					saveError={saveError}
					onClose={closeKeyDrawer}
					onDisable={disablePolicy}
					onSave={nextPolicy => {
						if (policyReadOnly) return;
						upsertPolicy.mutate(
							{
								kind: 'llm.policy',
								id: 'apiKey',
								value: nextPolicy
							},
							{ onSuccess: closeKeyDrawer }
						);
					}}
				/>
			) : null}
		</div>
	);
}

function AdvancedSettingsDrawer(props: {
	config?: GatewayConfig | null;
	policy?: LlmApiKeyPolicy | null;
	databaseBacked?: boolean;
	readOnly?: boolean;
	keyCount: number;
	help: SchemaHelp;
	saving: boolean;
	saveError?: string | null;
	onClose: () => void;
	onDisable: () => void;
	onSave: (policy: Partial<LlmApiKeyPolicy>) => void;
}) {
	const { t } = useI18n();
	return (
		<Drawer
			title={
				props.policy
					? t('keys.drawer.settings', 'Settings')
					: t('keys.drawer.enableAuth', 'Enable API key auth')
			}
			onClose={props.onClose}
			error={props.saveError}
		>
			<PolicyControls
				policy={props.policy}
				databaseBacked={props.databaseBacked}
				readOnly={props.readOnly}
				config={props.config}
				keyCount={props.keyCount}
				help={props.help}
				saving={props.saving}
				onDisable={props.onDisable}
				onSave={props.onSave}
			/>
		</Drawer>
	);
}

function PolicyControls(props: {
	config?: GatewayConfig | null;
	policy?: LlmApiKeyPolicy | null;
	databaseBacked?: boolean;
	readOnly?: boolean;
	keyCount: number;
	help: SchemaHelp;
	saving: boolean;
	onDisable: () => void;
	onSave: (policy: Partial<LlmApiKeyPolicy>) => void;
}) {
	const { t } = useI18n();
	const [mode, setMode] = useState(props.policy?.mode ?? 'optional');
	const [location, setLocation] = useState(() => authorizationLocationFrom(props.policy?.location));
	const patch: Partial<LlmApiKeyPolicy> = {
		mode,
		location: authorizationLocationToValue(location)
	};
	const locationDefaultDescription = t(
		'keys.policy.locationDefault',
		'By default, callers send Authorization: Bearer key.'
	);
	return (
		<div className="policy-controls api-key-policy-controls">
			<FieldGroup
				label={t('keys.policy.validationMode', 'Validation mode')}
				tooltip={props.help.field<LlmApiKeyPolicy>(
					'LocalAPIKeys',
					'mode',
					t(
						'keys.policy.validationModeTooltip',
						'Controls whether incoming requests must present a configured virtual API key.'
					)
				)}
			>
				<EnumSelector
					ariaLabel={t('keys.policy.validationMode', 'Validation mode')}
					value={mode}
					schema={props.help.fieldNode<LlmApiKeyPolicy>('LocalAPIKeys', 'mode')}
					labels={{
						strict: t('keys.policy.mode.strict', 'Strict'),
						optional: t('keys.policy.mode.optional', 'Optional'),
						permissive: t('keys.policy.mode.permissive', 'Permissive')
					}}
					onChange={value => setMode(value as 'strict' | 'optional' | 'permissive')}
				/>
			</FieldGroup>
			<CredentialLocationSetting
				help={props.help}
				value={location}
				defaultDescription={
					props.help.field<LlmApiKeyPolicy>(
						'LocalAPIKeys',
						'location',
						locationDefaultDescription
					) ?? locationDefaultDescription
				}
				description={
					props.help.definition(
						'AuthorizationLocation',
						t(
							'keys.policy.locationDescription',
							'Customize where virtual API keys are read from the request.'
						)
					) ??
					t(
						'keys.policy.locationDescription',
						'Customize where virtual API keys are read from the request.'
					)
				}
				onChange={setLocation}
			/>
			{props.policy && props.keyCount === 0 ? (
				<AdvancedSettingRow
					className="api-key-location-row"
					icon={<X size={17} />}
					title={t('keys.policy.disable', 'Disable API Key Policy')}
					description={t(
						'keys.policy.disableDescription',
						'Remove the API key policy entirely. Requests will not be validated against virtual API keys.'
					)}
					action={
						<Tooltip
							content={
								props.readOnly
									? t(
											'keys.policy.fileOwnedMessage',
											'This API key policy is file-owned and cannot be modified in hybrid mode.'
										)
									: t('keys.policy.disableTooltip', 'Disable API key policy')
							}
						>
							<Button danger disabled={props.saving || props.readOnly} onClick={props.onDisable}>
								{t('keys.policy.disableButton', 'Disable')}
							</Button>
						</Tooltip>
					}
				/>
			) : null}
			<ConfigDiffSaveActions
				config={props.config}
				resourceDiff={
					props.databaseBacked
						? () => ({
								original: props.policy ? apiKeyPolicyResourceValue(props.policy) : {},
								modified: patch
							})
						: undefined
				}
				diffTitle={
					props.policy
						? t('keys.policy.diffTitle', 'API key policy config diff')
						: t('keys.policy.enableAuthDiffTitle', 'Enable API key authentication')
				}
				saveLabel={
					props.policy
						? t('keys.policy.savePolicy', 'Save policy')
						: t('keys.page.enableAuth', 'Enable API key auth')
				}
				saving={props.saving}
				saveDisabled={props.readOnly}
				hybridFileWriteMessage={t(
					'keys.policy.fileOwnedMessage',
					'This API key policy is file-owned and cannot be modified in hybrid mode.'
				)}
				onSave={() => props.onSave(patch)}
				applyDiff={next => {
					Object.assign(getApiKeyPolicy(next), patch);
				}}
			/>
		</div>
	);
}

function apiKeyPolicyResourceValue(policy: LlmApiKeyPolicy) {
	const value: Partial<LlmApiKeyPolicy> = { ...policy };
	delete value.keys;
	return value;
}

type KeyFields = ReturnType<typeof keyFieldsFrom>;

// The gateway's format for `keyHash` (see APIKeyHash::parse).
function keyHashError(
	t: (key: string, fallback: string, vars?: Record<string, string | number>) => string,
	key: VirtualApiKey
) {
	if (!('keyHash' in key) || typeof key.keyHash !== 'string' || !key.keyHash) return null;
	return /^sha256:[0-9a-fA-F]{64}$/.test(key.keyHash)
		? null
		: t('keys.editor.keyHashError', 'Use sha256: followed by the 64 hex digit SHA-256 of the key.');
}

// The form fields for a key, other than the key itself.
function keyFieldsFrom(key: VirtualApiKey) {
	const metadata = metadataObject(key.metadata);
	const allowedModels = key.allowedModels ?? undefined;
	return {
		name: String(metadata.name ?? ''),
		metadataValues: stringMetadata(withoutManagedMetadata(metadata)),
		modelAccess: (allowedModels === undefined
			? 'unrestricted'
			: allowedModels.length === 0
				? 'deny'
				: 'restricted') as 'unrestricted' | 'deny' | 'restricted',
		allowedModels: allowedModels ?? [],
		budgets: structuredClone(key.budgets ?? []) as VirtualApiKeyBudget[]
	};
}

function KeyEditor(props: {
	initial: VirtualApiKey;
	config?: GatewayConfig | null;
	previousKey?: string;
	help: SchemaHelp;
	existingKeys: VirtualApiKey[];
	databaseConfigured: boolean;
	modelSuggestions: string[];
	databaseBacked: boolean;
	saving: boolean;
	saveError?: string | null;
	onCancel: () => void;
	onSave: (key: VirtualApiKey, previousKey?: string, createdRawKey?: string) => void;
}) {
	const { t } = useI18n();
	const isNew = !props.previousKey;
	const initialMetadata = metadataObject(props.initial.metadata);
	const [fields, setFields] = useState(() => keyFieldsFrom(props.initial));
	const { name, metadataValues, modelAccess, allowedModels, budgets } = fields;
	const [keyMode, setKeyMode] = useState<'auto' | 'custom'>(isNew ? 'auto' : 'custom');
	const [key, setKey] = useState(isNew || !hasKeyValue(props.initial) ? '' : props.initial.key);
	const [replaceKey, setReplaceKey] = useState(false);
	const [storeRaw, setStoreRaw] = useState(!keyHashSupported);
	const [hashed, setHashed] = useState<{ key: string; hash: string } | null>(null);
	const [submitted, setSubmitted] = useState(false);
	const replacing = isNew || replaceKey;
	// The gateway generates the key when a new one is saved without a value.
	const generate = isNew && keyMode === 'auto';
	const rawKey = key;
	const hashPending = replacing && !generate && !storeRaw && hashed?.key !== rawKey;
	useEffect(() => {
		if (generate || storeRaw || !rawKey) return;
		let current = true;
		void sha256KeyHash(rawKey).then(hash => {
			if (current) setHashed({ key: rawKey, hash });
		});
		return () => {
			current = false;
		};
	}, [generate, storeRaw, rawKey]);
	const draft = JSON.stringify({
		name,
		keyMode,
		key,
		replaceKey,
		storeRaw,
		metadataValues,
		modelAccess,
		allowedModels,
		budgets
	});
	const [initialDraft] = useState(() => draft);
	const nameRequired = (isNew || budgets.length > 0) && !name.trim();
	const duplicateName = isNew ? duplicateKeyName(name, props.existingKeys) : false;
	const modelError =
		modelAccess !== 'restricted'
			? null
			: allowedModels.length === 0
				? t('keys.editor.modelErrorEmpty', 'Add at least one model pattern or select Deny all.')
				: allowedModels.includes('*') && allowedModels.length > 1
					? t('keys.editor.modelErrorWildcard', "'*' cannot be combined with other model patterns.")
					: allowedModels.find(pattern => {
								const firstWildcard = pattern.indexOf('*');
								return (
									pattern !== '*' &&
									firstWildcard >= 0 &&
									firstWildcard !== 0 &&
									firstWildcard !== pattern.length - 1
								);
							})
						? t(
								'keys.editor.modelErrorWildcardPosition',
								'Wildcards are only supported at the beginning or end of a pattern.'
							)
						: allowedModels.some(pattern => pattern !== '*' && pattern.split('*').length > 2)
							? t(
									'keys.editor.modelErrorMultipleWildcards',
									'A model pattern can contain at most one wildcard.'
								)
							: null;
	const budgetNames = budgets.map(budget => budget.name.trim()).filter(Boolean);
	const invalidBudgets =
		budgets.some(
			budget =>
				!budget.name.trim() ||
				(budget.window && !budget.window.rolling.trim()) ||
				!Number.isFinite(budget.limit.amount) ||
				budget.limit.amount < 0 ||
				(budget.limit.unit === 'Tokens' && !Number.isInteger(budget.limit.amount))
		) || new Set(budgetNames).size !== budgetNames.length;
	const merged = useMergedEdits(props.previousKey ? props.initial : undefined, virtualKey(), [
		'$defs',
		'LocalAPIKey'
	]);

	function virtualKey() {
		const metadata: Record<string, unknown> = {
			...metadataValues,
			...(name.trim() ? { name: name.trim() } : {})
		};
		let value: VirtualApiKey;
		if (!replacing) {
			if (initialMetadata[keyHintMetadata] !== undefined) {
				metadata[keyHintMetadata] = initialMetadata[keyHintMetadata];
			}
			value = { ...props.initial, metadata };
		} else if (generate) {
			value = { metadata } as VirtualApiKey;
		} else if (storeRaw) {
			value = { key: rawKey, metadata };
		} else {
			if (rawKey.length >= 20) {
				metadata[keyHintMetadata] = `${rawKey.slice(0, 7)}...${rawKey.slice(-4)}`;
			}
			value = { keyHash: hashed?.hash ?? '', metadata };
		}
		if (modelAccess === 'unrestricted') delete value.allowedModels;
		else value.allowedModels = modelAccess === 'deny' ? [] : allowedModels;
		if (budgets.length) value.budgets = budgets;
		else delete value.budgets;
		return value;
	}

	// Checked on the saved value, which raw edits can change.
	const hashError = keyHashError(t, merged.value);

	function nextVirtualKey() {
		setSubmitted(true);
		return nameRequired || modelError || invalidBudgets || hashError ? null : merged.value;
	}

	function update(patch: Partial<KeyFields>) {
		setFields(current => ({ ...current, ...patch }));
	}

	function save() {
		const virtualKey = nextVirtualKey();
		if (!virtualKey) return;
		// Only a key whose hash was saved unchanged (e.g. not edited as raw YAML)
		// is shown to the user.
		const created =
			replacing &&
			!generate &&
			!storeRaw &&
			'keyHash' in virtualKey &&
			virtualKey.keyHash === hashed?.hash
				? rawKey
				: undefined;
		props.onSave(virtualKey, props.previousKey, created);
	}

	const keyInput = (
		<Input
			value={key}
			className="masked-secret-input"
			autoComplete="off"
			autoCorrect="off"
			autoCapitalize="none"
			data-1p-ignore="true"
			data-lpignore="true"
			data-form-type="other"
			name="agw-virtual-api-key"
			spellCheck={false}
			onChange={event => setKey(event.target.value)}
			placeholder="agw_sk_..."
		/>
	);

	return (
		<Drawer
			title={
				props.previousKey
					? t('keys.editor.editTitle', 'Edit virtual key')
					: t('keys.editor.createTitle', 'Create virtual key')
			}
			onClose={props.onCancel}
			error={props.saveError}
			dirty={draft !== initialDraft}
			saving={props.saving}
			raw={{
				schemaPath: ['$defs', 'LocalAPIKey'],
				value: () => merged.value,
				// The gateway generates a key when neither `key` nor `keyHash` is set.
				validationValue: value =>
					hasKeyValue(value as VirtualApiKey) || 'keyHash' in (value as object)
						? value
						: { ...(value as object), keyHash: `sha256:${'0'.repeat(64)}` },
				// The key or its hash stays as edited here: the form only replaces
				// it when asked to.
				onChange: value => {
					const next = value as VirtualApiKey;
					setFields(keyFieldsFrom(next));
					if (replacing) setStoreRaw(hasKeyValue(next) || !keyHashSupported);
					merged.reset(value);
				}
			}}
			footer={requestClose => (
				<ConfigDiffSaveActions
					config={props.config}
					resourceDiff={
						props.databaseBacked
							? {
									original: props.previousKey ? keyResourceForDisplay(props.initial) : {},
									modified: keyResourceForDisplay(merged.value)
								}
							: undefined
					}
					diffTitle={
						props.databaseBacked
							? t('keys.editor.diffTitleResource', 'Virtual API key resource diff')
							: t('keys.editor.diffTitleConfig', 'Virtual API key config diff')
					}
					saveLabel={t('keys.editor.saveLabel', 'Save key')}
					saving={props.saving}
					saveDisabled={hashPending}
					onCancel={requestClose}
					onSave={save}
					beforeDiff={() => Boolean(nextVirtualKey())}
					applyDiff={next => {
						const virtualKey = nextVirtualKey();
						if (virtualKey) {
							upsertVirtualKey(next, virtualKey, props.previousKey);
						}
					}}
				/>
			)}
		>
			<LostFieldsWarning lost={merged.lost} />
			<Field label={t('keys.editor.name', 'Name')}>
				<Input
					value={name}
					onChange={event => update({ name: event.target.value })}
					placeholder="Platform team"
				/>
			</Field>
			{submitted && hashError ? (
				<StatusBanner state="bad" title={t('keys.editor.invalidKeyHash', 'Invalid key hash')}>
					{hashError}
				</StatusBanner>
			) : null}
			{submitted && nameRequired ? (
				<StatusBanner state="bad" title={t('keys.editor.nameRequired', 'Name is required')}>
					{t(
						'keys.editor.nameRequiredBody',
						'Add a metadata name before saving this virtual API key.'
					)}
				</StatusBanner>
			) : null}
			{duplicateName ? (
				<StatusBanner state="warn" title={t('keys.editor.nameExists', 'Name already exists')}>
					{t(
						'keys.editor.nameExistsBody',
						'Another virtual key already uses this name. The key will still be created with a unique metadata id.'
					)}
				</StatusBanner>
			) : null}
			{isNew ? (
				<FieldGroup
					label={t('keys.editor.keyValue', 'Key value')}
					tooltip={props.help.field<VirtualApiKey>('LocalAPIKey', 'key')}
				>
					<Dropdown
						ariaLabel={t('keys.editor.keyValue', 'Key value')}
						value={keyMode}
						options={[
							{
								value: 'auto',
								label: t('keys.editor.autoGenerateOption', 'agw_sk_***** (auto generate)')
							},
							{ value: 'custom', label: t('keys.editor.useCustomKey', 'Use custom key') }
						]}
						onChange={value => setKeyMode(value as 'auto' | 'custom')}
					/>
				</FieldGroup>
			) : (
				<FieldGroup
					label={t('keys.editor.keyValue', 'Key value')}
					missing={replaceKey ? !key.trim() : undefined}
					tooltip={props.help.field<VirtualApiKey>('LocalAPIKey', 'key')}
				>
					<div className="key-editor-value-row">
						{replaceKey ? keyInput : <VirtualKeyValue apiKey={props.initial} />}
						<Button
							className="table-action"
							icon={replaceKey ? <X size={14} /> : <Pencil size={14} />}
							onClick={() => setReplaceKey(current => !current)}
						>
							{replaceKey
								? t('keys.editor.keepExisting', 'Keep existing')
								: t('keys.editor.edit', 'Edit')}
						</Button>
					</div>
				</FieldGroup>
			)}
			{isNew && keyMode === 'custom' ? (
				<Field
					label={t('keys.editor.keyValue', 'Key value')}
					missing={!key.trim()}
					tooltip={props.help.field<VirtualApiKey>('LocalAPIKey', 'key')}
				>
					{keyInput}
				</Field>
			) : null}
			{replacing && !generate ? (
				<Checkbox
					className="config-option-row"
					checked={storeRaw}
					disabled={!keyHashSupported}
					onChange={event => setStoreRaw(event.target.checked)}
				>
					<strong>{t('keys.editor.storeRaw', 'Store raw key')}</strong>
					<small>
						{keyHashSupported
							? t(
									'keys.editor.storeRawHint',
									'If unchecked, the key will not be shown again after saving.'
								)
							: t(
									'keys.editor.storeRawRequired',
									'The raw key must be stored unless this page is served over HTTPS or localhost.'
								)}
					</small>
				</Checkbox>
			) : null}
			<CollapsiblePolicySection
				icon={<CircleDollarSign size={17} />}
				title={t('keys.editor.budgetsTitle', 'Budgets')}
				description={t(
					'keys.editor.budgetsDescription',
					'Cap how much this key can spend or consume, per rolling window or in total.'
				)}
				summary={
					submitted && invalidBudgets ? (
						<Tag color="error">{t('keys.common.invalid', 'Invalid')}</Tag>
					) : budgets.length ? (
						t('keys.editor.budgetCount', '{count} budgets', { count: budgets.length })
					) : (
						t('keys.common.none', 'None')
					)
				}
			>
				{!props.databaseConfigured ? (
					<StatusBanner state="warn" title={t('keys.editor.dbRequired', 'Database required')}>
						{t('keys.editor.dbRequiredPrefix', 'API key budgets require ')}
						<code>config.database</code>
						{t('keys.editor.dbRequiredSuffix', ' to be configured.')}
					</StatusBanner>
				) : null}
				<BudgetEditor
					budgets={budgets}
					apiKeyName={keyName(props.initial)}
					onChange={value => update({ budgets: value })}
				/>
				{submitted && invalidBudgets ? (
					<StatusBanner state="bad" title={t('keys.editor.invalidBudgets', 'Invalid budgets')}>
						{t(
							'keys.editor.invalidBudgetsBody',
							'Budget names must be present and unique, and amounts must be non-negative whole numbers.'
						)}
					</StatusBanner>
				) : null}
			</CollapsiblePolicySection>
			<CollapsiblePolicySection
				icon={<Bot size={17} />}
				title={t('keys.editor.modelAccessTitle', 'Model access')}
				description={t(
					'keys.editor.modelAccessDescription',
					'Limit which requested model names this key can use.'
				)}
				summary={
					submitted && modelError ? (
						<Tag color="error">{t('keys.common.invalid', 'Invalid')}</Tag>
					) : modelAccess === 'unrestricted' ? (
						t('keys.editor.unrestricted', 'Unrestricted')
					) : modelAccess === 'deny' ? (
						<Tag color="error">{t('keys.editor.denyAll', 'Deny all')}</Tag>
					) : (
						t('keys.editor.patternCount', '{count} patterns', { count: allowedModels.length })
					)
				}
			>
				<FieldGroup
					label={t('keys.editor.accessMode', 'Access mode')}
					tooltip={props.help.field<VirtualApiKey>('LocalAPIKey', 'allowedModels')}
					hint={
						modelAccess === 'unrestricted'
							? t('keys.editor.accessUnrestrictedHint', 'This key can request any model.')
							: modelAccess === 'restricted'
								? t(
										'keys.editor.accessRestrictedHint',
										'Requests may only use models matching the patterns below.'
									)
								: t('keys.editor.accessDenyHint', 'This key cannot request any model.')
					}
				>
					<SegmentedControl
						ariaLabel={t('keys.editor.modelAccessTitle', 'Model access')}
						value={modelAccess}
						options={[
							{ value: 'unrestricted', label: t('keys.editor.unrestricted', 'Unrestricted') },
							{ value: 'restricted', label: t('keys.editor.selectedModels', 'Selected models') },
							{ value: 'deny', label: t('keys.editor.denyAll', 'Deny all') }
						]}
						onChange={value => update({ modelAccess: value })}
					/>
				</FieldGroup>
				{modelAccess === 'restricted' ? (
					<ListEditor
						label={t('keys.editor.allowedModels', 'Allowed model patterns')}
						tooltip={props.help.field<VirtualApiKey>('LocalAPIKey', 'allowedModels')}
						values={allowedModels}
						onChange={value => update({ allowedModels: value })}
						placeholder="gpt-5.5 or openai/*"
						emptyText={t('keys.editor.noPatterns', 'No model patterns configured.')}
						suggestions={props.modelSuggestions}
					/>
				) : null}
				{submitted && modelError ? (
					<StatusBanner
						state="bad"
						title={t('keys.editor.invalidModelAccess', 'Invalid model access')}
					>
						{modelError}
					</StatusBanner>
				) : null}
			</CollapsiblePolicySection>
			<CollapsiblePolicySection
				icon={<Tags size={17} />}
				title={t('keys.editor.metadataTitle', 'Metadata')}
				description={t(
					'keys.editor.metadataDescription',
					'Attach custom metadata to requests authenticated with this key.'
				)}
				summary={
					Object.keys(metadataValues).length
						? t('keys.editor.metadataCount', '{count} entries', {
								count: Object.keys(metadataValues).length
							})
						: t('keys.common.none', 'None')
				}
			>
				<KeyValueEditor
					tooltip={props.help.field<VirtualApiKey>('LocalAPIKey', 'metadata')}
					values={metadataValues}
					quickKeys={['user', 'group']}
					keyPlaceholder="owner"
					valuePlaceholder="platform"
					onChange={value => update({ metadataValues: value })}
				/>
			</CollapsiblePolicySection>
		</Drawer>
	);
}

function BudgetEditor(props: {
	budgets: VirtualApiKeyBudget[];
	apiKeyName: string;
	onChange: (budgets: VirtualApiKeyBudget[]) => void;
}) {
	const { t } = useI18n();
	const [editingIndex, setEditingIndex] = useState<number | null>(null);
	const status = useBudgetStatus({ enabled: props.budgets.length > 0 });
	const rows = useRowKeys(props.budgets.length);

	function addBudget() {
		props.onChange([
			...props.budgets,
			{
				name: '',
				limit: { unit: 'USD', amount: 0 },
				window: { rolling: '30d' },
				onBudgetExceeded: 'Audit'
			}
		]);
		setEditingIndex(props.budgets.length);
	}

	function updateBudget(index: number, value: VirtualApiKeyBudget) {
		props.onChange(
			props.budgets.map((budget, budgetIndex) => (budgetIndex === index ? value : budget))
		);
	}

	function removeBudget(index: number) {
		rows.remove(index);
		props.onChange(props.budgets.filter((_, budgetIndex) => budgetIndex !== index));
		setEditingIndex(current =>
			current === null || current === index ? null : current > index ? current - 1 : current
		);
	}

	return (
		<div className="api-key-budget-editor">
			{props.budgets.length === 0 ? (
				<div className="empty-inline">
					{t('keys.budgets.empty', 'No budgets configured. Usage is unlimited.')}
				</div>
			) : (
				<div className="api-key-budget-list">
					{props.budgets.map((budget, index) => {
						const editing = editingIndex === index;
						const live = status.data?.budgets.find(
							item => item.apiKeyName === props.apiKeyName && item.name === budget.name.trim()
						);
						return (
							<article className="api-key-budget-card" key={rows.keys[index]}>
								<header className="api-key-budget-card-header">
									<div className="api-key-budget-card-title">
										<strong>
											{budget.name.trim() || t('keys.budgets.untitled', 'Untitled budget')}
										</strong>
										{live?.usage.exceeded ? (
											<Tag color="error">{t('keys.budgets.exceeded', 'Exceeded')}</Tag>
										) : null}
									</div>
									<div className="button-row compact">
										<Button
											className="table-action"
											size="small"
											icon={editing ? <Check size={14} /> : <Pencil size={14} />}
											onClick={() => setEditingIndex(editing ? null : index)}
										>
											{editing ? t('keys.budgets.done', 'Done') : t('keys.budgets.edit', 'Edit')}
										</Button>
										<Button
											className="table-action danger"
											size="small"
											aria-label={t('keys.budgets.removeAria', 'Remove budget {index}', {
												index: index + 1
											})}
											icon={<Trash2 size={14} />}
											onClick={() => removeBudget(index)}
										>
											{t('keys.budgets.remove', 'Remove')}
										</Button>
									</div>
								</header>
								{editing ? (
									<div className="api-key-budget-form">
										<Field
											label={t('keys.budgets.name', 'Name')}
											hint={t('keys.budgets.nameHint', 'Stable identifier used for accounting.')}
										>
											<Input
												value={budget.name}
												onChange={event =>
													updateBudget(index, { ...budget, name: event.target.value })
												}
												placeholder="monthly-spend"
											/>
										</Field>
										<Field
											label={t('keys.budgets.window', 'Rolling window')}
											hint={t(
												'keys.budgets.windowHint',
												'Examples: 24h, 7d, or 30d. Leave empty for a budget that never resets.'
											)}
										>
											<Input
												value={budget.window?.rolling ?? ''}
												onChange={event =>
													updateBudget(index, {
														...budget,
														window: event.target.value.trim()
															? { rolling: event.target.value }
															: undefined
													})
												}
												placeholder="30d"
											/>
										</Field>
										<Field label={t('keys.budgets.limitAmount', 'Limit amount')}>
											<InputNumber
												style={{ width: '100%' }}
												min={0}
												step={budget.limit.unit === 'USD' ? 0.01 : 1}
												aria-label={t('keys.budgets.amountAria', 'Budget {index} amount', {
													index: index + 1
												})}
												value={Number.isFinite(budget.limit.amount) ? budget.limit.amount : null}
												onChange={value =>
													updateBudget(index, {
														...budget,
														limit: { ...budget.limit, amount: value ?? Number.NaN }
													})
												}
											/>
										</Field>
										<FieldGroup label={t('keys.budgets.limitUnit', 'Limit unit')}>
											<SegmentedControl
												ariaLabel={t('keys.budgets.unitAria', 'Budget {index} unit', {
													index: index + 1
												})}
												value={budget.limit.unit}
												options={[
													{ value: 'USD', label: 'USD' },
													{ value: 'Tokens', label: 'Tokens' }
												]}
												onChange={unit =>
													updateBudget(index, {
														...budget,
														limit: { ...budget.limit, unit }
													})
												}
											/>
										</FieldGroup>
										<FieldGroup
											label={t('keys.budgets.exceededWhen', 'When limit is reached')}
											className="api-key-budget-form-wide"
										>
											<SegmentedControl
												ariaLabel={t('keys.budgets.enforcementAria', 'Budget {index} enforcement', {
													index: index + 1
												})}
												value={budget.onBudgetExceeded}
												options={[
													{
														value: 'Block',
														label: t('keys.budgets.blockRequests', 'Block requests'),
														description: t('keys.budgets.blockRequestsDesc', 'Return 429')
													},
													{
														value: 'Audit',
														label: t('keys.budgets.auditOnly', 'Audit only'),
														description: t('keys.budgets.auditOnlyDesc', 'Continue serving')
													}
												]}
												onChange={onBudgetExceeded =>
													updateBudget(index, { ...budget, onBudgetExceeded })
												}
											/>
										</FieldGroup>
									</div>
								) : (
									<BudgetUsage
										budget={budget}
										live={live}
										loading={status.isLoading}
										unavailable={Boolean(status.error)}
									/>
								)}
							</article>
						);
					})}
				</div>
			)}
			<div className="button-row">
				<Button size="small" icon={<Plus size={15} />} onClick={addBudget}>
					{t('keys.budgets.add', 'Add budget')}
				</Button>
			</div>
		</div>
	);
}

function BudgetUsage(props: {
	budget: VirtualApiKeyBudget;
	live?: BudgetStatus;
	loading: boolean;
	unavailable: boolean;
}) {
	const { t } = useI18n();
	const { budget, live } = props;
	if (props.loading) {
		return (
			<div className="api-key-budget-usage muted">
				{t('keys.budgets.loadingUsage', 'Loading usage…')}
			</div>
		);
	}
	if (props.unavailable) {
		return (
			<div className="api-key-budget-usage muted">
				{t('keys.budgets.usageUnavailable', 'Live usage is unavailable.')}
			</div>
		);
	}
	const { used, fraction, level } = budgetProgress(budget, live);
	return (
		<div className="api-key-budget-usage">
			<div className="api-key-budget-usage-row">
				<span>
					<strong>{budgetAmountLabel(used, budget.limit.unit)}</strong>
					{t('keys.budgets.usedOfLimit', ' of {limit} used', {
						limit: budgetAmountLabel(budget.limit.amount, budget.limit.unit)
					})}
				</span>
				<span>
					{live
						? `${Math.round(fraction * 100)}% · ${
								live.window.end === null
									? t('keys.budgets.neverResets', 'never resets')
									: t('keys.budgets.resetsAt', 'resets {time}', {
											time: formatRelativeTime(new Date(live.window.end).toISOString())
										})
							}`
						: t('keys.budgets.noUsage', 'No usage recorded yet · {window}', {
								window: budget.window
									? t('keys.budgets.rollingWindow', '{window} rolling window', {
											window: budget.window.rolling
										})
									: t('keys.budgets.neverResets', 'never resets')
							})}
				</span>
			</div>
			<div className="api-key-budget-meter">
				<div className={level} style={{ width: `${fraction * 100}%` }} />
			</div>
		</div>
	);
}

function budgetProgress(budget: VirtualApiKeyBudget, live?: BudgetStatus) {
	const used = live ? Number(live.usage.used) : 0;
	const limit =
		Number.isFinite(budget.limit.amount) && budget.limit.amount > 0 ? budget.limit.amount : 0;
	const fraction = limit > 0 ? Math.min(used / limit, 1) : 0;
	const exceeded = Boolean(live?.usage.exceeded) || (limit > 0 && used >= limit);
	return { used, fraction, level: exceeded ? 'bad' : fraction >= 0.8 ? 'warn' : '' };
}

function budgetAmountLabel(amount: number, unit: VirtualApiKeyBudget['limit']['unit']) {
	if (!Number.isFinite(amount)) return unit === 'USD' ? '$0' : '0 tokens';
	return unit === 'USD'
		? `$${amount.toLocaleString(undefined, { maximumFractionDigits: 9 })}`
		: `${formatNumber(amount)} tokens`;
}

function newVirtualKey(): VirtualApiKey {
	return {
		key: '',
		metadata: { name: '' }
	};
}

async function sha256KeyHash(value: string) {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
	return `sha256:${Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')}`;
}

function modeLabel(
	t: (key: string, fallback: string, vars?: Record<string, string | number>) => string,
	mode: string
) {
	const labels: Record<string, string> = {
		strict: t('keys.policy.mode.strict', 'Strict'),
		optional: t('keys.policy.mode.optional', 'Optional'),
		permissive: t('keys.policy.mode.permissive', 'Permissive')
	};
	return labels[mode] ?? mode;
}

function keyName(key: VirtualApiKey) {
	const metadata = metadataObject(key.metadata);
	return typeof metadata.name === 'string' ? metadata.name : '';
}

function virtualKeyDeleteLabel(key: VirtualApiKey) {
	const name = keyName(key).trim();
	return name || keyDisplay(key);
}

function duplicateKeyName(name: string, keys: VirtualApiKey[]) {
	const normalized = normalizeKeyName(name);
	if (!normalized) return false;
	return keys.some(key => normalizeKeyName(keyName(key)) === normalized);
}

function normalizeKeyName(name: string) {
	return name.trim().toLowerCase();
}

function keyId(key: VirtualApiKey) {
	const metadata = metadataObject(key.metadata);
	const id = metadata[apiKeyIdMetadata];
	return typeof id === 'string' && id.trim() ? id.trim() : '';
}

function keyResourceForDisplay(key: VirtualApiKey) {
	const value = structuredClone(key);
	if (value.metadata && typeof value.metadata === 'object') {
		value.metadata = withoutServerMetadata(metadataObject(value.metadata));
	}
	return value;
}

function virtualKeyUrlRef(key: VirtualApiKey, index: number) {
	const id = keyId(key);
	if (id) return `id:${id}`;
	const name = keyName(key).trim();
	return name ? `name:${name}` : `index:${index}`;
}

function linkedVirtualKey(value: string | null, keys: VirtualApiKey[]) {
	if (!value || value === 'new' || value === 'settings') return null;
	if (value.startsWith('id:')) {
		const id = value.slice('id:'.length);
		return keys.find(key => keyId(key) === id) ?? null;
	}
	if (value.startsWith('name:')) {
		const name = value.slice('name:'.length);
		return keys.find(key => keyName(key) === name) ?? null;
	}
	if (value.startsWith('index:')) {
		const index = Number(value.slice('index:'.length));
		return Number.isInteger(index) ? (keys[index] ?? null) : null;
	}
	return null;
}

function VirtualKeyValue(props: { apiKey: VirtualApiKey; revealed?: boolean }) {
	const { t } = useI18n();
	const [shown, setShown] = useState(props.revealed ?? false);
	if (!hasKeyValue(props.apiKey)) {
		return (
			<div className="virtual-key-value">
				<code>{keyDisplay(props.apiKey)}</code>
				<Tooltip content={t('keys.keyValue.cannotShow', 'This key cannot be shown again')}>
					<Tag>{t('keys.keyValue.hashed', 'hashed')}</Tag>
				</Tooltip>
			</div>
		);
	}
	const value = props.apiKey.key;
	return (
		<div className="virtual-key-value">
			<code>{shown ? value : keyDisplay(props.apiKey)}</code>
			<div className="virtual-key-value-actions">
				<Tooltip
					content={
						shown
							? t('keys.keyValue.hideFull', 'Hide full key')
							: t('keys.keyValue.showFull', 'Show full key')
					}
				>
					<Button
						className="table-action"
						aria-label={
							shown
								? t('keys.keyValue.hideFull', 'Hide full key')
								: t('keys.keyValue.showFull', 'Show full key')
						}
						icon={shown ? <EyeOff size={14} /> : <Eye size={14} />}
						onClick={() => setShown(current => !current)}
					>
						{shown ? t('keys.keyValue.hide', 'Hide') : t('keys.keyValue.show', 'Show')}
					</Button>
				</Tooltip>
				<CopyButton value={value} layout="key" />
			</div>
		</div>
	);
}

function AllowedModelsSummary(props: { value?: string[] | null }) {
	const { t } = useI18n();
	if (props.value == null)
		return <span className="muted">{t('keys.summary.unrestricted', 'unrestricted')}</span>;
	if (props.value.length === 0)
		return <Tag color="error">{t('keys.summary.denyAll', 'deny all')}</Tag>;
	if (props.value.length === 1) {
		return (
			<Tag>
				{props.value[0] === '*' ? t('keys.summary.allModels', 'all models') : props.value[0]}
			</Tag>
		);
	}
	return <Tag>{t('keys.summary.patterns', '{count} patterns', { count: props.value.length })}</Tag>;
}

function BudgetSummary(props: {
	apiKeyName: string;
	value?: VirtualApiKeyBudget[];
	status?: BudgetStatusResponse;
}) {
	const { t } = useI18n();
	const budgets = props.value ?? [];
	if (!budgets.length) return <span className="muted">—</span>;
	const keys = contentKeys(budgets.map(budget => budget.name));
	return (
		<div className="key-budget-summary">
			{budgets.map((budget, index) => {
				const live = props.status?.budgets.find(
					item => item.apiKeyName === props.apiKeyName && item.name === budget.name
				);
				const { used, fraction, level } = budgetProgress(budget, live);
				return (
					<Tooltip
						key={keys[index]}
						content={t('keys.summary.budgetUsage', '{used} of {limit} {scope}', {
							used: budgetAmountLabel(used, budget.limit.unit),
							limit: budgetAmountLabel(budget.limit.amount, budget.limit.unit),
							scope: budget.window
								? t('keys.summary.perWindow', 'per {window}', { window: budget.window.rolling })
								: t('keys.summary.total', 'total')
						})}
					>
						<div className="key-budget-summary-row">
							<span className="key-budget-summary-name">{budget.name}</span>
							<div className="api-key-budget-meter">
								<div className={level} style={{ width: `${fraction * 100}%` }} />
							</div>
							<span className="key-budget-summary-pct">{Math.round(fraction * 100)}%</span>
						</div>
					</Tooltip>
				);
			})}
		</div>
	);
}

function MetadataSummary(props: { value: unknown }) {
	const metadata = withoutManagedMetadata(metadataObject(props.value));
	const entries = Object.entries(metadata);
	if (!entries.length) return <span className="muted">—</span>;
	return (
		<div className="metadata-summary">
			{entries.slice(0, 3).map(([key, value]) => (
				<Tag key={key}>
					{key}: {String(value)}
				</Tag>
			))}
			{entries.length > 3 ? <span className="muted">+{entries.length - 3}</span> : null}
		</div>
	);
}

function metadataObject(value: unknown): Record<string, unknown> {
	return value && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

function withoutManagedMetadata(value: Record<string, unknown>) {
	const next = withoutServerMetadata(value);
	delete next.name;
	delete next[keyHintMetadata];
	return next;
}

function withoutServerMetadata(value: Record<string, unknown>) {
	return Object.fromEntries(
		Object.entries(value).filter(
			([key]) => key === keyHintMetadata || !key.startsWith(managedMetadataPrefix)
		)
	);
}

// The metadata the key/value editor can show. Other values are kept as they are
// by the merge on save.
function stringMetadata(value: Record<string, unknown>) {
	return Object.fromEntries(
		Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
	);
}
