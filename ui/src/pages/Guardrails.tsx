import { useBlocker } from '@tanstack/react-router';
import { Button, Checkbox, Collapse, Input } from 'antd';
import { Braces, ListChecks, Pencil, Plus, Save, ShieldCheck, Trash2 } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';

import azureIcon from '@/assets/providers/azure.svg';
import bedrockIcon from '@/assets/providers/bedrock.svg';
import googleCloudIcon from '@/assets/providers/googlecloud.svg';
import openAiIcon from '@/assets/providers/openai.svg';
import { CloudRegionCombobox } from '@/components/CloudRegionCombobox';
import { ConfigDiffSaveActions } from '@/components/ConfigDiffDrawer';
import { UnsupportedInForm, useMergedEdits, useRowKeys } from '@/components/EditorContracts';
import { EnumSelector } from '@/components/EnumSelector';
import {
	ConfirmDialog,
	Drawer,
	DrawerSaveButton,
	Field,
	FieldGroup,
	PageHeader,
	Panel,
	StatusBanner,
	YamlBlock
} from '@/components/Primitives';
import { setLlmGuardrails } from '@/config';
import { useStickyQueryParam } from '@/drawerRouteState';
import type {
	AnalyzeTextConfig,
	AzureContentSafety,
	BedrockGuardrails,
	DetectJailbreakConfig,
	GoogleModelArmor,
	Moderation,
	RegexRules,
	RequestRejection,
	RequestRejection1,
	Webhook
} from '@/gateway-config';
import {
	useConfigResourcesByKind,
	useDeleteConfigResource,
	useRawGatewayConfig,
	useRuntimeInfo,
	useUpsertPolicyResource
} from '@/hooks';
import { useI18n } from '@/i18n';
import { deepEqual, mergeEdits } from '@/mergeEdits';
import { BackendPoliciesField } from '@/policies/PolicyFormControls';
import { cleanEmpty } from '@/policies/policyUtils';
import { type SchemaHelp, useSchemaHelp } from '@/schemaHelp';
import type { GatewayConfig, LlmGuardrail } from '@/types';

type BuiltinRule = 'ssn' | 'creditCard' | 'phoneNumber' | 'email' | 'caSin';
type GuardPhase = 'request' | 'response';
type GuardObject = NonNullable<LlmGuardrail['request']>[number];
type GuardKind =
	| 'builtin'
	| 'regex'
	| 'webhook'
	| 'openAIModeration'
	| 'bedrockGuardrails'
	| 'googleModelArmor'
	| 'azureContentSafety';
type GuardDraftBase = {
	kind: GuardKind;
	rejectionStatus: string;
	rejectionBody: string;
	policies?: unknown;
	// The saved guard this draft edits, so fields the form does not show are kept.
	source?: GuardObject;
};
type RemoteGuardDraftBase = GuardDraftBase & {
	failureMode: 'failClosed' | 'failOpen';
	action: 'reject' | 'audit';
};
type UnsupportedGuardDraft = {
	kind: 'unsupported';
	raw: GuardObject;
};
type BuiltinGuardDraft = GuardDraftBase & {
	kind: 'builtin';
	action: RegexAction;
	builtins: BuiltinRule[];
};
type RegexGuardDraft = GuardDraftBase & {
	kind: 'regex';
	action: RegexAction;
	patterns: string[];
};
type WebhookGuardDraft = RemoteGuardDraftBase & {
	kind: 'webhook';
	target: string;
};
type OpenAIModerationGuardDraft = RemoteGuardDraftBase & {
	kind: 'openAIModeration';
	model: string;
};
type BedrockGuardDraft = RemoteGuardDraftBase & {
	kind: 'bedrockGuardrails';
	guardrailIdentifier: string;
	guardrailVersion: string;
	region: string;
};
type GoogleModelArmorGuardDraft = RemoteGuardDraftBase & {
	kind: 'googleModelArmor';
	templateId: string;
	projectId: string;
	location: string;
};
type AzureContentSafetyGuardDraft = RemoteGuardDraftBase & {
	kind: 'azureContentSafety';
	endpoint: string;
	severityThreshold: string;
	analyzeApiVersion: string;
	blocklistNames: string;
	haltOnBlocklistHit: boolean;
	detectJailbreak: boolean;
	jailbreakApiVersion: string;
};
type GuardDraft =
	| UnsupportedGuardDraft
	| BuiltinGuardDraft
	| RegexGuardDraft
	| WebhookGuardDraft
	| OpenAIModerationGuardDraft
	| BedrockGuardDraft
	| GoogleModelArmorGuardDraft
	| AzureContentSafetyGuardDraft;
type SupportedGuardDraft = Exclude<GuardDraft, UnsupportedGuardDraft>;
type RemoteGuardDraft = Exclude<SupportedGuardDraft, BuiltinGuardDraft | RegexGuardDraft>;
type RegexAction = 'mask' | 'reject' | 'audit';
type RegexRulesShape = {
	action?: RegexAction;
	rules?: Array<{ builtin?: BuiltinRule; pattern?: string }>;
};
type GuardrailDraft = {
	request: GuardDraft[];
	response: GuardDraft[];
};

type Translate = ReturnType<typeof useI18n>['t'];

type GuardKindOption = {
	value: GuardKind;
	label: string;
	labelKey: string;
	description?: string;
	descriptionKey?: string;
	icon: ReactNode;
};

const builtinOptions: Array<{ value: BuiltinRule; label: string; labelKey: string }> = [
	{ value: 'email', label: 'Email', labelKey: 'guardrails.builtin.email' },
	{ value: 'phoneNumber', label: 'Phone', labelKey: 'guardrails.builtin.phone' },
	{ value: 'creditCard', label: 'Credit card', labelKey: 'guardrails.builtin.creditCard' },
	{ value: 'ssn', label: 'SSN', labelKey: 'guardrails.builtin.ssn' },
	{ value: 'caSin', label: 'CA SIN', labelKey: 'guardrails.builtin.caSin' }
];

const requestGuardKinds: GuardKindOption[] = [
	{
		value: 'builtin',
		label: 'Built-in detectors',
		labelKey: 'guardrails.kind.builtin',
		description: 'Detect common sensitive data types with built-in regex rules.',
		descriptionKey: 'guardrails.kind.builtinDescription',
		icon: <ListChecks size={16} />
	},
	{
		value: 'regex',
		label: 'Custom regex',
		labelKey: 'guardrails.kind.regex',
		icon: <Braces size={16} />
	},
	{
		value: 'webhook',
		label: 'Webhook',
		labelKey: 'guardrails.kind.webhook',
		icon: <ShieldCheck size={16} />
	},
	{
		value: 'openAIModeration',
		label: 'OpenAI Moderation',
		labelKey: 'guardrails.kind.openAIModeration',
		icon: <GuardrailProviderIcon src={openAiIcon} alt="" />
	},
	{
		value: 'bedrockGuardrails',
		label: 'Bedrock Guardrails',
		labelKey: 'guardrails.kind.bedrockGuardrails',
		icon: <GuardrailProviderIcon src={bedrockIcon} alt="" />
	},
	{
		value: 'googleModelArmor',
		label: 'Google Model Armor',
		labelKey: 'guardrails.kind.googleModelArmor',
		icon: <GuardrailProviderIcon src={googleCloudIcon} alt="" />
	},
	{
		value: 'azureContentSafety',
		label: 'Azure Content Safety',
		labelKey: 'guardrails.kind.azureContentSafety',
		icon: <GuardrailProviderIcon src={azureIcon} alt="" />
	}
];

const responseGuardKinds: GuardKindOption[] = requestGuardKinds.filter(
	kind => kind.value !== 'openAIModeration'
);

function guardKindOptions(t: Translate, kinds: GuardKindOption[]) {
	return kinds.map(option => ({
		...option,
		label: t(option.labelKey, option.label),
		description:
			option.descriptionKey && option.description
				? t(option.descriptionKey, option.description)
				: option.description
	}));
}

function GuardrailProviderIcon(props: { src: string; alt: string }) {
	return <img className="guardrail-provider-icon" src={props.src} alt={props.alt} />;
}

export function GuardrailsPage() {
	const { t } = useI18n();
	const runtime = useRuntimeInfo();
	const hybrid = runtime.data?.ui.configStoreMode === 'hybrid';
	const policyQuery = useConfigResourcesByKind('llm.policy');
	const resource = policyQuery.data?.resources.find(resource => resource.id === 'guardrails');
	const guardrails = (resource?.value ?? null) as LlmGuardrail | null;
	const fileOwned = resource?.source === 'file';
	const isLoading = runtime.isLoading || policyQuery.isLoading;
	const error = runtime.error ?? policyQuery.error;
	const diffConfig = useRawGatewayConfig({ enabled: !isLoading && !(hybrid && !fileOwned) });
	const upsertPolicy = useUpsertPolicyResource();
	const deleteResource = useDeleteConfigResource();
	const help = useSchemaHelp();
	const saving = upsertPolicy.isPending || deleteResource.isPending;
	const saveError = upsertPolicy.error?.message ?? deleteResource.error?.message ?? null;
	const [removeAllOpen, setRemoveAllOpen] = useState(false);

	function save(nextGuardrails: LlmGuardrail) {
		upsertPolicy.mutate({
			kind: 'llm.policy',
			id: 'guardrails',
			value: nextGuardrails
		});
	}

	function remove() {
		deleteResource.mutate(
			{ kind: 'llm.policy', id: 'guardrails' },
			{
				onSuccess: () => setRemoveAllOpen(false)
			}
		);
	}

	return (
		<div className="page-stack">
			<PageHeader
				title={t('guardrails.page.title', 'LLM Guardrails')}
				description={t(
					'guardrails.page.description',
					'Apply prompt and response guardrails to all LLM models.'
				)}
				actions={
					guardrails ? (
						<Button
							danger
							icon={<Trash2 size={16} />}
							disabled={saving || (hybrid && fileOwned)}
							onClick={() => setRemoveAllOpen(true)}
						>
							{t('guardrails.page.remove', 'Remove')}
						</Button>
					) : null
				}
			/>

			{saveError ? (
				<StatusBanner state="bad" title={t('guardrails.page.saveFailed', 'Save failed')}>
					{saveError}
				</StatusBanner>
			) : null}

			<Panel>
				{isLoading ? (
					<StatusBanner
						state="loading"
						title={t('guardrails.page.loading', 'Loading guardrails')}
					/>
				) : error ? (
					<StatusBanner
						state="bad"
						title={t('guardrails.page.configUnavailable', 'Configuration API unavailable')}
					>
						{error.message}
					</StatusBanner>
				) : policyQuery.forbidden ? (
					<StatusBanner
						state="warn"
						title={t('guardrails.page.hiddenTitle', 'Guardrails are hidden')}
					>
						{t('guardrails.page.hiddenBody', 'Your access does not include viewing LLM policies.')}
					</StatusBanner>
				) : (
					<GuardrailsEditor
						key={JSON.stringify(guardrails ?? emptyGuardrails())}
						initial={guardrails ?? emptyGuardrails()}
						config={diffConfig.data}
						help={help}
						databaseBacked={hybrid && !fileOwned}
						saving={saving}
						saveError={saveError}
						onSave={save}
					/>
				)}
			</Panel>
			{removeAllOpen ? (
				<ConfirmDialog
					title={t('guardrails.page.removeAllTitle', 'Remove all LLM guardrails?')}
					destructive
					confirmLabel={t('guardrails.page.removeAllConfirm', 'Remove guardrails')}
					confirmDisabled={saving}
					onCancel={() => setRemoveAllOpen(false)}
					onConfirm={remove}
				>
					<p>
						{t(
							'guardrails.page.removeAllBody',
							'Remove all request and response guardrails? LLM traffic will no longer be checked by these rules.'
						)}
					</p>
				</ConfirmDialog>
			) : null}
		</div>
	);
}

function GuardrailsEditor(props: {
	initial: LlmGuardrail;
	config?: GatewayConfig | null;
	databaseBacked?: boolean;
	help: SchemaHelp;
	saving: boolean;
	saveError?: string | null;
	onSave: (guardrails: LlmGuardrail) => void;
}) {
	const { t } = useI18n();
	const initialDraft = useMemo(() => draftFromGuardrails(props.initial), [props.initial]);
	const [draft, setDraft] = useState<GuardrailDraft>(() => initialDraft);
	const [error, setError] = useState<string | null>(null);
	const value = buildGuardrails(draft, props.initial);
	const [initialValue] = useState(value);
	const dirty = !deepEqual(value, initialValue);
	const blocker = useBlocker({
		shouldBlockFn: ({ current, next }) => dirty && current.pathname !== next.pathname,
		enableBeforeUnload: dirty,
		withResolver: true
	});

	function validate() {
		const validationError = validateDraft(draft, t);
		setError(validationError);
		return !validationError;
	}

	function applyDraft(nextDraft: GuardrailDraft) {
		setDraft(nextDraft);
		const validationError = validateDraft(nextDraft, t);
		setError(validationError);
	}

	function save() {
		if (validate()) props.onSave(value);
	}

	return (
		<div className="guardrails-editor">
			{blocker.status === 'blocked' ? (
				<ConfirmDialog
					title={t('guardrails.editor.discardTitle', 'Discard unsaved changes?')}
					destructive
					confirmLabel={t('guardrails.editor.discardConfirm', 'Discard changes')}
					onCancel={blocker.reset}
					onConfirm={blocker.proceed}
				>
					<p>
						{t(
							'guardrails.editor.discardBody',
							'Your guardrail changes have not been saved and will be lost.'
						)}
					</p>
				</ConfirmDialog>
			) : null}
			{error ? (
				<StatusBanner state="bad" title={t('guardrails.editor.invalid', 'Invalid guardrails')}>
					{error}
				</StatusBanner>
			) : null}
			{props.saveError ? (
				<StatusBanner state="bad" title={t('guardrails.page.saveFailed', 'Save failed')}>
					{props.saveError}
				</StatusBanner>
			) : null}
			<GuardrailSection
				phase="request"
				help={props.help}
				guards={draft.request}
				onChange={request => applyDraft({ ...draft, request })}
			/>
			<GuardrailSection
				phase="response"
				help={props.help}
				guards={draft.response}
				onChange={response => applyDraft({ ...draft, response })}
			/>
			{dirty ? (
				<ConfigDiffSaveActions
					config={props.config}
					resourceDiff={
						props.databaseBacked
							? () => ({
									original: props.initial,
									modified: value
								})
							: undefined
					}
					diffTitle={t('guardrails.editor.diffTitle', 'Guardrails config diff')}
					saveLabel={t('guardrails.editor.saveLabel', 'Save guardrails')}
					saving={props.saving}
					onSave={save}
					beforeDiff={validate}
					applyDiff={next => setLlmGuardrails(next, value)}
				/>
			) : null}
		</div>
	);
}

function emptyGuardrails(): LlmGuardrail {
	return {
		request: [],
		response: []
	} as LlmGuardrail;
}

function GuardrailSection(props: {
	phase: GuardPhase;
	help: SchemaHelp;
	guards: GuardDraft[];
	onChange: (guards: GuardDraft[]) => void;
}) {
	const { t } = useI18n();
	const [guardDrawer, setGuardDrawer] = useStickyQueryParam('guard');
	const [deletingIndex, setDeletingIndex] = useState<number | null>(null);
	const title =
		props.phase === 'request'
			? t('guardrails.section.requestTitle', 'Request guards')
			: t('guardrails.section.responseTitle', 'Response guards');
	const description =
		props.phase === 'request'
			? t(
					'guardrails.section.requestDescription',
					'Inspect prompts before they reach the upstream model.'
				)
			: t(
					'guardrails.section.responseDescription',
					'Inspect model output before it is returned to the caller.'
				);
	const addOpen = guardDrawer === `${props.phase}:new`;
	const rows = useRowKeys(props.guards.length);
	const editingIndex = guardDrawerIndex(guardDrawer, props.phase, props.guards.length);

	function closeGuardDrawer() {
		setGuardDrawer(null, 'replace');
	}

	function patch(index: number, next: GuardDraft) {
		props.onChange(props.guards.map((guard, guardIndex) => (guardIndex === index ? next : guard)));
	}

	return (
		<section className="policy-form-section guardrail-section">
			<div className="policy-form-section-header">
				<span className="policy-form-section-icon">
					<ShieldCheck size={17} />
				</span>
				<div>
					<h4>{title}</h4>
					<p>{description}</p>
				</div>
			</div>
			<div className="policy-form-section-body">
				{props.guards.length === 0 ? (
					<p className="muted-copy">{t('guardrails.section.noGuards', 'No guards configured.')}</p>
				) : null}
				{props.guards.map((guard, index) => (
					<GuardCard
						key={rows.keys[index]}
						phase={props.phase}
						guard={guard}
						index={index}
						onEdit={() => setGuardDrawer(`${props.phase}:${index}`)}
						onRemove={() => setDeletingIndex(index)}
					/>
				))}
				<AddGuardButton onOpen={() => setGuardDrawer(`${props.phase}:new`)} />
				{addOpen ? (
					<AddGuardModal
						phase={props.phase}
						help={props.help}
						onClose={closeGuardDrawer}
						onAdd={guard => {
							props.onChange([...props.guards, guard]);
							closeGuardDrawer();
						}}
					/>
				) : null}
				{editingIndex != null && props.guards[editingIndex] ? (
					<EditGuardDrawer
						phase={props.phase}
						help={props.help}
						guard={props.guards[editingIndex]}
						onClose={closeGuardDrawer}
						onApply={guard => {
							patch(editingIndex, guard);
							closeGuardDrawer();
						}}
					/>
				) : null}
				{deletingIndex != null && props.guards[deletingIndex] ? (
					<ConfirmDialog
						title={t('guardrails.section.removeTitle', 'Remove guardrail?')}
						destructive
						confirmLabel={t('guardrails.section.removeConfirm', 'Remove guardrail')}
						onCancel={() => setDeletingIndex(null)}
						onConfirm={() => {
							rows.remove(deletingIndex);
							props.onChange(props.guards.filter((_, guardIndex) => guardIndex !== deletingIndex));
							setDeletingIndex(null);
						}}
					>
						<p>
							{t('guardrails.section.removeBodyBefore', 'Remove the ')}
							<strong>{guardKindLabel(props.guards[deletingIndex].kind, t)}</strong>
							{t('guardrails.section.removeBodyAfter', ' guard? This takes effect immediately.')}
						</p>
					</ConfirmDialog>
				) : null}
			</div>
		</section>
	);
}

function AddGuardButton(props: { onOpen: () => void }) {
	const { t } = useI18n();
	return (
		<Button icon={<Plus size={16} />} onClick={props.onOpen}>
			{t('guardrails.section.addGuard', 'Add guard')}
		</Button>
	);
}

function AddGuardModal(props: {
	phase: GuardPhase;
	help: SchemaHelp;
	onClose: () => void;
	onAdd: (guard: GuardDraft) => void;
}) {
	const { t } = useI18n();
	const options = guardKindOptions(
		t,
		props.phase === 'request' ? requestGuardKinds : responseGuardKinds
	);
	const schemaPath = ['$defs', props.phase === 'request' ? 'RequestGuard' : 'ResponseGuard'];
	const [kind, setKind] = useState<GuardKind | ''>('');
	const [guard, setGuard] = useState<GuardDraft | null>(null);
	const merged = useMergedEdits(undefined, guard ? buildGuard(guard) : undefined, schemaPath);

	function selectKind(value: string) {
		const nextKind = value as GuardKind;
		setKind(nextKind);
		setGuard(emptyGuardDraft(nextKind));
		merged.reset(undefined);
	}

	return (
		<Drawer
			title={t('guardrails.addModal.title', 'Add {phase} guard', {
				phase:
					props.phase === 'request'
						? t('guardrails.phase.request', 'Request')
						: t('guardrails.phase.response', 'Response')
			})}
			onClose={props.onClose}
			dirty={guard != null}
			raw={{
				schemaPath,
				// Before a type is chosen, raw mode starts from nothing.
				value: () => merged.value ?? null,
				onChange: value => {
					const next = draftFromGuard(value as GuardObject);
					setGuard(next);
					merged.reset(value);
					if (next.kind !== 'unsupported') setKind(next.kind);
				},
				empty: buildGuard(emptyGuardDraft())
			}}
			footer={requestClose => (
				<div className="button-row">
					<Button onClick={requestClose}>{t('guardrails.common.cancel', 'Cancel')}</Button>
					<DrawerSaveButton
						disabled={!merged.value}
						onClick={() => guard && merged.value && props.onAdd(withValue(guard, merged.value))}
					>
						<Plus size={16} />
						{t('guardrails.addModal.addGuard', 'Add guard')}
					</DrawerSaveButton>
				</div>
			)}
		>
			<FieldGroup
				label={t('guardrails.guardType.label', 'Guard type')}
				tooltip={guardTypeHelp(props.phase, props.help, t)}
			>
				<EnumSelector
					ariaLabel={t('guardrails.guardType.label', 'Guard type')}
					value={kind}
					options={options}
					schema={props.help.node(schemaPath)}
					placeholder={t('guardrails.guardType.placeholder', 'Select guard type')}
					allowEmpty
					onChange={selectKind}
				/>
			</FieldGroup>
			{guard?.kind === 'unsupported' ? (
				<UnsupportedInForm supports="the guard types and options it lists" />
			) : guard ? (
				<section className="guardrail-rule-card compact">
					<GuardFields phase={props.phase} help={props.help} guard={guard} onChange={setGuard} />
				</section>
			) : null}
		</Drawer>
	);
}

function GuardCard(props: {
	phase: GuardPhase;
	guard: GuardDraft;
	index: number;
	onEdit: () => void;
	onRemove: () => void;
}) {
	const { t } = useI18n();
	return (
		<section className="guardrail-summary-card">
			<div className="guardrail-rule-header">
				<span className="guardrail-rule-title">
					{guardKindIcon(props.guard.kind)}
					<strong>{guardKindLabel(props.guard.kind, t)}</strong>
				</span>
				<div className="button-row compact">
					<Button
						className="table-action"
						size="small"
						icon={<Pencil size={14} />}
						onClick={props.onEdit}
					>
						{t('guardrails.guardCard.edit', 'Edit')}
					</Button>
					<Button
						className="table-action danger"
						size="small"
						icon={<Trash2 size={14} />}
						onClick={props.onRemove}
					>
						{t('guardrails.guardCard.remove', 'Remove')}
					</Button>
				</div>
			</div>
			<p className="muted-copy">{guardSummary(props.guard, t)}</p>
			{props.guard.kind === 'unsupported' ? (
				<Collapse
					size="small"
					items={[
						{
							key: 'raw',
							label: t('guardrails.guardCard.rawYaml', 'Raw guard YAML'),
							children: <YamlBlock value={props.guard.raw} />
						}
					]}
				/>
			) : null}
			{props.guard.kind !== 'unsupported' && props.guard.policies ? (
				<Collapse
					size="small"
					items={[
						{
							key: 'policies',
							label: t('guardrails.guardCard.backendPolicies', 'Backend policies'),
							children: <YamlBlock value={props.guard.policies} />
						}
					]}
				/>
			) : null}
		</section>
	);
}

function EditGuardDrawer(props: {
	phase: GuardPhase;
	help: SchemaHelp;
	guard: GuardDraft;
	onClose: () => void;
	onApply: (guard: GuardDraft) => void;
}) {
	const { t } = useI18n();
	const schemaPath = ['$defs', props.phase === 'request' ? 'RequestGuard' : 'ResponseGuard'];
	const [draft, setDraft] = useState<GuardDraft>(props.guard);
	const merged = useMergedEdits(buildGuard(props.guard), buildGuard(draft), schemaPath);

	return (
		<Drawer
			title={t('guardrails.editDrawer.title', 'Edit {phase} guard', {
				phase:
					props.phase === 'request'
						? t('guardrails.phase.request', 'Request')
						: t('guardrails.phase.response', 'Response')
			})}
			onClose={props.onClose}
			dirty={JSON.stringify(draft) !== JSON.stringify(props.guard)}
			raw={{
				schemaPath,
				value: () => merged.value,
				onChange: value => {
					setDraft(draftFromGuard(value as GuardObject));
					merged.reset(value);
				},
				empty: buildGuard(emptyGuardDraft())
			}}
			footer={requestClose => (
				<div className="button-row">
					<Button onClick={requestClose}>{t('guardrails.common.cancel', 'Cancel')}</Button>
					<DrawerSaveButton onClick={() => props.onApply(withValue(draft, merged.value))}>
						<Save size={16} />
						{t('guardrails.editDrawer.applyChanges', 'Apply changes')}
					</DrawerSaveButton>
				</div>
			)}
		>
			{draft.kind === 'unsupported' ? (
				<UnsupportedInForm supports="the guard types and options it lists" />
			) : (
				<>
					<FieldGroup
						label={t('guardrails.guardType.label', 'Guard type')}
						tooltip={guardTypeHelp(props.phase, props.help, t)}
					>
						<EnumSelector
							ariaLabel={t('guardrails.guardType.label', 'Guard type')}
							value={draft.kind}
							options={guardKindOptions(
								t,
								props.phase === 'request' ? requestGuardKinds : responseGuardKinds
							)}
							schema={props.help.node(schemaPath)}
							onChange={value => {
								setDraft(emptyGuardDraft(value));
								merged.reset(undefined);
							}}
						/>
					</FieldGroup>
					<section className="guardrail-rule-card compact">
						<GuardFields phase={props.phase} help={props.help} guard={draft} onChange={setDraft} />
					</section>
				</>
			)}
		</Drawer>
	);
}

function GuardFields(props: {
	phase: GuardPhase;
	help: SchemaHelp;
	guard: SupportedGuardDraft;
	onChange: (guard: SupportedGuardDraft) => void;
	patch?: (next: Partial<SupportedGuardDraft>) => void;
}) {
	const patch =
		props.patch ??
		((next: Partial<SupportedGuardDraft>) =>
			props.onChange({ ...props.guard, ...next } as SupportedGuardDraft));
	return (
		<>
			{props.guard.kind === 'builtin' ? (
				<BuiltinGuardFields
					phase={props.phase}
					help={props.help}
					guard={props.guard}
					onChange={props.onChange}
				/>
			) : null}
			{props.guard.kind === 'regex' ? (
				<RegexGuardFields
					phase={props.phase}
					help={props.help}
					guard={props.guard}
					onChange={props.onChange}
				/>
			) : null}
			{props.guard.kind === 'webhook' ? (
				<WebhookGuardFields help={props.help} guard={props.guard} onChange={patch} />
			) : null}
			{props.guard.kind === 'openAIModeration' ? (
				<OpenAIModerationFields help={props.help} guard={props.guard} onChange={patch} />
			) : null}
			{props.guard.kind === 'bedrockGuardrails' ? (
				<BedrockGuardFields help={props.help} guard={props.guard} onChange={patch} />
			) : null}
			{props.guard.kind === 'googleModelArmor' ? (
				<GoogleModelArmorFields help={props.help} guard={props.guard} onChange={patch} />
			) : null}
			{props.guard.kind === 'azureContentSafety' ? (
				<AzureContentSafetyFields
					phase={props.phase}
					help={props.help}
					guard={props.guard}
					onChange={patch}
				/>
			) : null}
			{props.guard.kind !== 'builtin' && props.guard.kind !== 'regex' ? (
				<>
					<RemoteGuardFields help={props.help} guard={props.guard} onChange={patch} />
					<BackendPoliciesField
						key={props.guard.kind}
						help={props.help}
						value={props.guard.policies}
						onChange={policies => patch({ policies })}
					/>
					{props.guard.action === 'reject' ? (
						<RejectionFields
							phase={props.phase}
							help={props.help}
							guard={props.guard}
							onChange={patch}
						/>
					) : null}
				</>
			) : null}
		</>
	);
}

function BuiltinGuardFields(props: {
	phase: GuardPhase;
	help: SchemaHelp;
	guard: BuiltinGuardDraft;
	onChange: (guard: SupportedGuardDraft) => void;
}) {
	const { t } = useI18n();
	function patch(next: Partial<BuiltinGuardDraft>) {
		props.onChange({ ...props.guard, ...next });
	}
	return (
		<>
			<FieldGroup
				label={t('guardrails.builtin.action', 'Action')}
				path="regex.action"
				tooltip={props.help.field<RegexRules>('RegexRules', 'action')}
			>
				<EnumSelector
					ariaLabel={t('guardrails.builtin.action', 'Action')}
					value={props.guard.action}
					options={[
						{
							value: 'reject',
							label: t('guardrails.regex.rejectDetectorLabel', 'Reject request'),
							description: t(
								'guardrails.regex.rejectDetectorDescription',
								'Reject the request when a detector matches.'
							)
						},
						{
							value: 'mask',
							label: t('guardrails.regex.maskLabel', 'Mask matched text'),
							description: t(
								'guardrails.regex.maskDescription',
								'Replace matched content and continue.'
							)
						},
						{
							value: 'audit',
							label: t('guardrails.regex.auditLabel', 'Audit'),
							description: t(
								'guardrails.regex.auditDescription',
								'Record matches without rejecting or masking.'
							)
						}
					]}
					schema={props.help.node(['$defs', 'RegexRules', 'properties', 'action'])}
					onChange={value => patch({ action: value })}
				/>
			</FieldGroup>
			<FieldGroup
				className="guardrail-builtins"
				label={t('guardrails.kind.builtin', 'Built-in detectors')}
				path="regex.rules"
				tooltip={props.help.field<RegexRules>('RegexRules', 'rules')}
			>
				<div className="method-grid">
					{builtinOptions.map(option => {
						const selected = props.guard.builtins.includes(option.value);
						return (
							<Button
								shape="round"
								type={selected ? 'primary' : 'default'}
								aria-pressed={selected}
								key={option.value}
								onClick={() =>
									patch({
										builtins: selected
											? props.guard.builtins.filter(item => item !== option.value)
											: [...props.guard.builtins, option.value]
									})
								}
							>
								{t(option.labelKey, option.label)}
							</Button>
						);
					})}
				</div>
			</FieldGroup>
			{props.guard.action === 'reject' ? (
				<RejectionFields
					phase={props.phase}
					help={props.help}
					guard={props.guard}
					onChange={next => patch(next as Partial<BuiltinGuardDraft>)}
				/>
			) : null}
		</>
	);
}

function RegexGuardFields(props: {
	phase: GuardPhase;
	help: SchemaHelp;
	guard: RegexGuardDraft;
	onChange: (guard: SupportedGuardDraft) => void;
}) {
	const { t } = useI18n();
	function patch(next: Partial<RegexGuardDraft>) {
		props.onChange({ ...props.guard, ...next });
	}
	return (
		<>
			<FieldGroup
				label={t('guardrails.builtin.action', 'Action')}
				path="regex.action"
				tooltip={props.help.field<RegexRules>('RegexRules', 'action')}
			>
				<EnumSelector
					ariaLabel={t('guardrails.builtin.action', 'Action')}
					value={props.guard.action}
					options={[
						{
							value: 'reject',
							label: t('guardrails.regex.rejectPatternLabel', 'Reject request'),
							description: t(
								'guardrails.regex.rejectPatternDescription',
								'Reject the request when a regex matches.'
							)
						},
						{
							value: 'mask',
							label: t('guardrails.regex.maskLabel', 'Mask matched text'),
							description: t(
								'guardrails.regex.maskDescription',
								'Replace matched content and continue.'
							)
						},
						{
							value: 'audit',
							label: t('guardrails.regex.auditLabel', 'Audit'),
							description: t(
								'guardrails.regex.auditDescription',
								'Record matches without rejecting or masking.'
							)
						}
					]}
					schema={props.help.node(['$defs', 'RegexRules', 'properties', 'action'])}
					onChange={value => patch({ action: value })}
				/>
			</FieldGroup>
			<PatternList
				help={props.help}
				patterns={props.guard.patterns}
				onChange={patterns => patch({ patterns })}
			/>
			{props.guard.action === 'reject' ? (
				<RejectionFields
					phase={props.phase}
					help={props.help}
					guard={props.guard}
					onChange={next => patch(next as Partial<RegexGuardDraft>)}
				/>
			) : null}
		</>
	);
}

function WebhookGuardFields(props: {
	help: SchemaHelp;
	guard: WebhookGuardDraft;
	onChange: (next: Partial<SupportedGuardDraft>) => void;
}) {
	const { t } = useI18n();
	return (
		<Field
			label={t('guardrails.webhook.target', 'Webhook target')}
			path="webhook.target.host"
			tooltip={props.help.field<Webhook>('Webhook', 'target')}
			hint={t('guardrails.webhook.targetHint', 'Backend host URL for guardrail checks.')}
		>
			<Input
				value={props.guard.target}
				onChange={event =>
					props.onChange({
						target: event.target.value
					} as Partial<SupportedGuardDraft>)
				}
				placeholder="http://guardrail.internal:8080"
			/>
		</Field>
	);
}

function RemoteGuardFields(props: {
	help: SchemaHelp;
	guard: RemoteGuardDraft;
	onChange: (next: Partial<SupportedGuardDraft>) => void;
}) {
	const { t } = useI18n();
	return (
		<div className="form-grid">
			<FieldGroup
				label={t('guardrails.remote.failureMode', 'Failure mode')}
				path={`${props.guard.kind}.failureMode`}
				tooltip={props.help.field<Moderation>('Moderation', 'failureMode')}
			>
				<EnumSelector
					ariaLabel={t('guardrails.remote.failureMode', 'Failure mode')}
					value={props.guard.failureMode}
					options={[
						{
							value: 'failClosed',
							label: t('guardrails.remote.failClosedLabel', 'Fail closed'),
							description: t(
								'guardrails.remote.failClosedDescription',
								'Reject when the provider is unavailable or errors.'
							)
						},
						{
							value: 'failOpen',
							label: t('guardrails.remote.failOpenLabel', 'Fail open'),
							description: t(
								'guardrails.remote.failOpenDescription',
								'Continue when the provider is unavailable or errors.'
							)
						}
					]}
					schema={props.help.node(['$defs', 'Moderation', 'properties', 'failureMode'])}
					onChange={value =>
						props.onChange({
							failureMode: value
						} as Partial<SupportedGuardDraft>)
					}
				/>
			</FieldGroup>
			<FieldGroup
				label={t('guardrails.remote.action', 'Action')}
				path={`${props.guard.kind}.action`}
				tooltip={props.help.field<Moderation>('Moderation', 'action')}
			>
				<EnumSelector
					ariaLabel={t('guardrails.remote.action', 'Action')}
					value={props.guard.action}
					options={[
						{
							value: 'reject',
							label: t('guardrails.remote.rejectLabel', 'Reject'),
							description: t('guardrails.remote.rejectDescription', 'Enforce the provider verdict.')
						},
						{
							value: 'audit',
							label: t('guardrails.remote.auditLabel', 'Audit'),
							description: t(
								'guardrails.remote.auditDescription',
								'Record the verdict without blocking.'
							)
						}
					]}
					schema={props.help.node(['$defs', 'Moderation', 'properties', 'action'])}
					onChange={value =>
						props.onChange({
							action: value
						} as Partial<SupportedGuardDraft>)
					}
				/>
			</FieldGroup>
		</div>
	);
}

function OpenAIModerationFields(props: {
	help: SchemaHelp;
	guard: OpenAIModerationGuardDraft;
	onChange: (next: Partial<SupportedGuardDraft>) => void;
}) {
	const { t } = useI18n();
	return (
		<Field
			label={t('guardrails.openai.model', 'Moderation model')}
			path="openAIModeration.model"
			tooltip={props.help.field<Moderation>('Moderation', 'model')}
			hint={t('guardrails.openai.modelHint', 'Optional. Defaults to omni-moderation-latest.')}
		>
			<Input
				value={props.guard.model}
				onChange={event =>
					props.onChange({
						model: event.target.value
					} as Partial<SupportedGuardDraft>)
				}
				placeholder="omni-moderation-latest"
			/>
		</Field>
	);
}

function BedrockGuardFields(props: {
	help: SchemaHelp;
	guard: BedrockGuardDraft;
	onChange: (next: Partial<SupportedGuardDraft>) => void;
}) {
	const { t } = useI18n();
	return (
		<div className="form-grid">
			<Field
				label={t('guardrails.bedrock.identifier', 'Guardrail identifier')}
				path="bedrockGuardrails.guardrailIdentifier"
				tooltip={props.help.field<BedrockGuardrails>('BedrockGuardrails', 'guardrailIdentifier')}
			>
				<Input
					value={props.guard.guardrailIdentifier}
					onChange={event =>
						props.onChange({
							guardrailIdentifier: event.target.value
						} as Partial<SupportedGuardDraft>)
					}
				/>
			</Field>
			<Field
				label={t('guardrails.bedrock.version', 'Guardrail version')}
				path="bedrockGuardrails.guardrailVersion"
				tooltip={props.help.field<BedrockGuardrails>('BedrockGuardrails', 'guardrailVersion')}
			>
				<Input
					value={props.guard.guardrailVersion}
					onChange={event =>
						props.onChange({
							guardrailVersion: event.target.value
						} as Partial<SupportedGuardDraft>)
					}
				/>
			</Field>
			<Field
				label={t('guardrails.bedrock.region', 'AWS region')}
				path="bedrockGuardrails.region"
				tooltip={props.help.field<BedrockGuardrails>('BedrockGuardrails', 'region')}
			>
				<CloudRegionCombobox
					cloud="aws"
					ariaLabel={t('guardrails.bedrock.region', 'AWS region')}
					value={props.guard.region}
					onChange={value =>
						props.onChange({
							region: value
						} as Partial<SupportedGuardDraft>)
					}
					placeholder="us-west-2"
				/>
			</Field>
		</div>
	);
}

function GoogleModelArmorFields(props: {
	help: SchemaHelp;
	guard: GoogleModelArmorGuardDraft;
	onChange: (next: Partial<SupportedGuardDraft>) => void;
}) {
	const { t } = useI18n();
	return (
		<div className="form-grid">
			<Field
				label={t('guardrails.google.templateId', 'Template ID')}
				path="googleModelArmor.templateId"
				tooltip={props.help.field<GoogleModelArmor>('GoogleModelArmor', 'templateId')}
			>
				<Input
					value={props.guard.templateId}
					onChange={event =>
						props.onChange({
							templateId: event.target.value
						} as Partial<SupportedGuardDraft>)
					}
				/>
			</Field>
			<Field
				label={t('guardrails.google.projectId', 'Project ID')}
				path="googleModelArmor.projectId"
				tooltip={props.help.field<GoogleModelArmor>('GoogleModelArmor', 'projectId')}
			>
				<Input
					value={props.guard.projectId}
					onChange={event =>
						props.onChange({
							projectId: event.target.value
						} as Partial<SupportedGuardDraft>)
					}
				/>
			</Field>
			<Field
				label={t('guardrails.google.location', 'Location')}
				path="googleModelArmor.location"
				tooltip={props.help.field<GoogleModelArmor>('GoogleModelArmor', 'location')}
				hint={t('guardrails.google.locationHint', 'Optional. Defaults to us-central1.')}
			>
				<CloudRegionCombobox
					cloud="google"
					ariaLabel={t('guardrails.google.location', 'Location')}
					value={props.guard.location}
					onChange={value =>
						props.onChange({
							location: value
						} as Partial<SupportedGuardDraft>)
					}
					placeholder="us-central1"
				/>
			</Field>
		</div>
	);
}

function AzureContentSafetyFields(props: {
	phase: GuardPhase;
	help: SchemaHelp;
	guard: AzureContentSafetyGuardDraft;
	onChange: (next: Partial<SupportedGuardDraft>) => void;
}) {
	const { t } = useI18n();
	return (
		<>
			<Field
				label={t('guardrails.azure.endpoint', 'Endpoint')}
				path="azureContentSafety.endpoint"
				tooltip={props.help.field<AzureContentSafety>('AzureContentSafety', 'endpoint')}
			>
				<Input
					value={props.guard.endpoint}
					onChange={event =>
						props.onChange({
							endpoint: event.target.value
						} as Partial<SupportedGuardDraft>)
					}
					placeholder="resource.cognitiveservices.azure.com"
				/>
			</Field>
			<div className="form-grid">
				<Field
					label={t('guardrails.azure.severityThreshold', 'Severity threshold')}
					path="azureContentSafety.analyzeText.severityThreshold"
					tooltip={props.help.field<AnalyzeTextConfig>('AnalyzeTextConfig', 'severityThreshold')}
					hint={t('guardrails.azure.severityThresholdHint', 'Optional. 0-6; default is 2.')}
				>
					<Input
						value={props.guard.severityThreshold}
						onChange={event =>
							props.onChange({
								severityThreshold: event.target.value
							} as Partial<SupportedGuardDraft>)
						}
						placeholder="2"
					/>
				</Field>
				<Field
					label={t('guardrails.azure.analyzeApiVersion', 'Analyze API version')}
					path="azureContentSafety.analyzeText.apiVersion"
					tooltip={props.help.field<AnalyzeTextConfig>('AnalyzeTextConfig', 'apiVersion')}
				>
					<Input
						value={props.guard.analyzeApiVersion}
						onChange={event =>
							props.onChange({
								analyzeApiVersion: event.target.value
							} as Partial<SupportedGuardDraft>)
						}
						placeholder="2024-09-01"
					/>
				</Field>
				<Field
					label={t('guardrails.azure.blocklists', 'Blocklists')}
					path="azureContentSafety.analyzeText.blocklistNames"
					tooltip={props.help.field<AnalyzeTextConfig>('AnalyzeTextConfig', 'blocklistNames')}
					hint={t('guardrails.azure.blocklistsHint', 'Comma-separated names.')}
				>
					<Input
						value={props.guard.blocklistNames}
						onChange={event =>
							props.onChange({
								blocklistNames: event.target.value
							} as Partial<SupportedGuardDraft>)
						}
					/>
				</Field>
			</div>
			<Checkbox
				checked={props.guard.haltOnBlocklistHit}
				onChange={event =>
					props.onChange({
						haltOnBlocklistHit: event.target.checked
					} as Partial<SupportedGuardDraft>)
				}
			>
				{t('guardrails.azure.haltOnBlocklistHit', 'Halt on blocklist hit')}
			</Checkbox>
			{props.phase === 'request' ? (
				<>
					<Checkbox
						checked={props.guard.detectJailbreak}
						onChange={event =>
							props.onChange({
								detectJailbreak: event.target.checked
							} as Partial<SupportedGuardDraft>)
						}
					>
						{t('guardrails.azure.detectJailbreak', 'Detect jailbreak attempts')}
					</Checkbox>
					{props.guard.detectJailbreak ? (
						<Field
							label={t('guardrails.azure.jailbreakApiVersion', 'Jailbreak API version')}
							path="azureContentSafety.detectJailbreak.apiVersion"
							tooltip={props.help.field<DetectJailbreakConfig>(
								'DetectJailbreakConfig',
								'apiVersion'
							)}
						>
							<Input
								value={props.guard.jailbreakApiVersion}
								onChange={event =>
									props.onChange({
										jailbreakApiVersion: event.target.value
									} as Partial<SupportedGuardDraft>)
								}
								placeholder="2024-02-15-preview"
							/>
						</Field>
					) : null}
				</>
			) : null}
		</>
	);
}

function RejectionFields(props: {
	phase: GuardPhase;
	help: SchemaHelp;
	guard: GuardDraftBase;
	onChange: (next: Partial<SupportedGuardDraft>) => void;
}) {
	const { t } = useI18n();
	return (
		<div className="form-grid">
			<Field
				label={t('guardrails.rejection.status', 'Rejection status')}
				path="rejection.status"
				tooltip={
					props.phase === 'request'
						? props.help.field<RequestRejection>('RequestRejection', 'status')
						: props.help.field<RequestRejection1>('RequestRejection1', 'status')
				}
			>
				<Input
					value={props.guard.rejectionStatus}
					onChange={event =>
						props.onChange({
							rejectionStatus: event.target.value
						} as Partial<SupportedGuardDraft>)
					}
					placeholder="403"
				/>
			</Field>
			<Field
				label={t('guardrails.rejection.body', 'Rejection body')}
				path="rejection.body"
				tooltip={
					props.phase === 'request'
						? props.help.field<RequestRejection>(
								'RequestRejection',
								'body',
								t(
									'guardrails.rejection.bodyTooltip',
									'Response body returned when content is rejected.'
								)
							)
						: props.help.field<RequestRejection1>(
								'RequestRejection1',
								'body',
								t(
									'guardrails.rejection.bodyTooltip',
									'Response body returned when content is rejected.'
								)
							)
				}
			>
				<Input.TextArea
					rows={4}
					value={props.guard.rejectionBody}
					onChange={event =>
						props.onChange({
							rejectionBody: event.target.value
						} as Partial<SupportedGuardDraft>)
					}
					placeholder="The request was rejected due to inappropriate content"
				/>
			</Field>
		</div>
	);
}

function PatternList(props: {
	help: SchemaHelp;
	patterns: string[];
	onChange: (patterns: string[]) => void;
}) {
	const { t } = useI18n();
	const rows = useRowKeys(props.patterns.length);
	return (
		<FieldGroup
			className="guardrail-pattern-list"
			label={t('guardrails.regex.patterns', 'Custom regex patterns')}
			path="regex.rules"
			tooltip={props.help.field<RegexRules>('RegexRules', 'rules')}
		>
			{props.patterns.map((pattern, index) => (
				<div className="guardrail-pattern-row" key={rows.keys[index]}>
					<Input
						className="mono-input"
						value={pattern}
						onChange={event =>
							props.onChange(
								props.patterns.map((item, itemIndex) =>
									itemIndex === index ? event.target.value : item
								)
							)
						}
						placeholder="(?i)secret-[a-z0-9]+"
					/>
					<Button
						className="guardrail-pattern-remove"
						danger
						aria-label={t('guardrails.regex.removePattern', 'Remove pattern')}
						icon={<Trash2 size={16} />}
						onClick={() => {
							rows.remove(index);
							props.onChange(props.patterns.filter((_, itemIndex) => itemIndex !== index));
						}}
					/>
				</div>
			))}
			<Button icon={<Plus size={16} />} onClick={() => props.onChange([...props.patterns, ''])}>
				{t('guardrails.regex.addPattern', 'Add pattern')}
			</Button>
		</FieldGroup>
	);
}

function draftFromGuardrails(guardrails: LlmGuardrail): GuardrailDraft {
	return {
		request: (guardrails.request ?? []).map(draftFromGuard),
		response: ((guardrails.response ?? []) as GuardObject[]).map(draftFromGuard)
	};
}

function draftFromGuard(guard: GuardObject): GuardDraft {
	const draft = parseGuard(guard);
	return draft.kind === 'unsupported' ? draft : { ...draft, source: guard };
}

function parseGuard(guard: GuardObject): GuardDraft {
	const base = rejectionDraft(guard);
	if ('regex' in guard && guard.regex && typeof guard.regex === 'object') {
		const regex = guard.regex as RegexRulesShape;
		const rules = Array.isArray(regex.rules) ? regex.rules : [];
		const action = regex.action ?? 'mask';
		const builtins = rules.flatMap(rule =>
			'builtin' in rule ? [rule.builtin as BuiltinRule] : []
		);
		const patterns = rules.flatMap(rule => ('pattern' in rule ? [String(rule.pattern)] : []));
		// The form edits either built-in detectors or patterns; a guard with both
		// (or neither) is edited as raw YAML.
		if (Boolean(builtins.length) === Boolean(patterns.length))
			return { kind: 'unsupported', raw: guard };
		return builtins.length
			? ({ ...base, kind: 'builtin', action, builtins } satisfies BuiltinGuardDraft)
			: ({ ...base, kind: 'regex', action, patterns } satisfies RegexGuardDraft);
	}
	if ('webhook' in guard && guard.webhook && typeof guard.webhook === 'object') {
		const webhook = guard.webhook as Record<string, unknown>;
		if ('service' in valueRecord(webhook.target)) return { kind: 'unsupported', raw: guard };
		return {
			...base,
			kind: 'webhook',
			target: targetToHost(webhook.target),
			...remoteDraft(webhook),
			policies: valueRecord(webhook.target).policies
		};
	}
	if (
		'openAIModeration' in guard &&
		guard.openAIModeration &&
		typeof guard.openAIModeration === 'object'
	) {
		const moderation = guard.openAIModeration as Record<string, unknown>;
		return {
			...base,
			...remoteDraft(moderation),
			kind: 'openAIModeration',
			model: String(moderation.model ?? ''),
			policies: moderation.policies
		};
	}
	if (
		'bedrockGuardrails' in guard &&
		guard.bedrockGuardrails &&
		typeof guard.bedrockGuardrails === 'object'
	) {
		const bedrock = guard.bedrockGuardrails as Record<string, unknown>;
		return {
			...base,
			...remoteDraft(bedrock),
			kind: 'bedrockGuardrails',
			guardrailIdentifier: String(bedrock.guardrailIdentifier ?? ''),
			guardrailVersion: String(bedrock.guardrailVersion ?? ''),
			region: String(bedrock.region ?? ''),
			policies: bedrock.policies
		};
	}
	if (
		'googleModelArmor' in guard &&
		guard.googleModelArmor &&
		typeof guard.googleModelArmor === 'object'
	) {
		const google = guard.googleModelArmor as Record<string, unknown>;
		return {
			...base,
			...remoteDraft(google),
			kind: 'googleModelArmor',
			templateId: String(google.templateId ?? ''),
			projectId: String(google.projectId ?? ''),
			location: String(google.location ?? ''),
			policies: google.policies
		};
	}
	if (
		'azureContentSafety' in guard &&
		guard.azureContentSafety &&
		typeof guard.azureContentSafety === 'object'
	) {
		const azure = guard.azureContentSafety as Record<string, unknown>;
		const analyze = valueRecord(azure.analyzeText);
		const jailbreak = valueRecord(azure.detectJailbreak);
		return {
			...base,
			...remoteDraft(azure),
			kind: 'azureContentSafety',
			endpoint: String(azure.endpoint ?? ''),
			severityThreshold: analyze.severityThreshold == null ? '' : String(analyze.severityThreshold),
			analyzeApiVersion: String(analyze.apiVersion ?? ''),
			blocklistNames: Array.isArray(analyze.blocklistNames)
				? analyze.blocklistNames.join(', ')
				: '',
			haltOnBlocklistHit: Boolean(analyze.haltOnBlocklistHit),
			detectJailbreak: Boolean(azure.detectJailbreak),
			jailbreakApiVersion: String(jailbreak.apiVersion ?? ''),
			policies: azure.policies
		};
	}
	return { kind: 'unsupported', raw: guard };
}

function remoteDraft(
	value: Record<string, unknown>
): Pick<RemoteGuardDraftBase, 'failureMode' | 'action'> {
	return {
		failureMode: value.failureMode === 'failOpen' ? 'failOpen' : 'failClosed',
		action: value.action === 'audit' ? 'audit' : 'reject'
	};
}

function rejectionDraft(
	guard: GuardObject
): Pick<GuardDraftBase, 'rejectionStatus' | 'rejectionBody'> {
	return {
		rejectionStatus: guard.rejection?.status ? String(guard.rejection.status) : '',
		rejectionBody: typeof guard.rejection?.body === 'string' ? guard.rejection.body : ''
	};
}

// Each guard keeps the fields the form hides through its `source`; other
// guardrail settings (e.g. `streaming`) come from the original.
function buildGuardrails(draft: GuardrailDraft, original: LlmGuardrail): LlmGuardrail {
	const request = draft.request.map(buildGuard);
	const response = draft.response.map(buildGuard);
	return cleanEmpty({
		...original,
		request: request.length ? request : undefined,
		response: response.length ? response : undefined
	}) as LlmGuardrail;
}

// Applies the form's fields onto the guard's source, keeping fields the form
// does not show (see mergeEdits).
function buildGuard(guard: GuardDraft): GuardObject {
	const built = buildGuardFields(guard);
	if (guard.kind === 'unsupported' || !guard.source) return built;
	const baseline = buildGuardFields(parseGuard(guard.source));
	return mergeEdits(guard.source, baseline, built).value as GuardObject;
}

// A drawer's draft with the guard it saves. The draft keeps the form's fields
// (which the guardrails page validates) even where the guard would not parse
// back into them, e.g. a regex guard with no patterns yet.
function withValue(guard: GuardDraft, value: GuardObject): GuardDraft {
	return guard.kind === 'unsupported' ? { ...guard, raw: value } : { ...guard, source: value };
}

function buildGuardFields(guard: GuardDraft): GuardObject {
	switch (guard.kind) {
		case 'unsupported':
			return guard.raw;
		case 'builtin':
			return buildBuiltinGuard(guard);
		case 'regex':
			return buildRegexGuard(guard);
		case 'webhook':
			return withRejection(guard, {
				webhook: cleanEmpty({
					target: cleanEmpty({ host: guard.target.trim(), policies: guard.policies }),
					...remoteValue(guard)
				})
			});
		case 'openAIModeration':
			return withRejection(guard, {
				openAIModeration: cleanEmpty({
					...remoteValue(guard),
					model: guard.model.trim() || undefined,
					policies: guard.policies
				})
			});
		case 'bedrockGuardrails':
			return withRejection(guard, {
				bedrockGuardrails: cleanEmpty({
					...remoteValue(guard),
					guardrailIdentifier: guard.guardrailIdentifier.trim(),
					guardrailVersion: guard.guardrailVersion.trim(),
					region: guard.region.trim(),
					policies: guard.policies
				})
			});
		case 'googleModelArmor':
			return withRejection(guard, {
				googleModelArmor: cleanEmpty({
					...remoteValue(guard),
					templateId: guard.templateId.trim(),
					projectId: guard.projectId.trim(),
					location: guard.location.trim() || undefined,
					policies: guard.policies
				})
			});
		case 'azureContentSafety':
			return withRejection(guard, {
				azureContentSafety: cleanEmpty({
					...remoteValue(guard),
					endpoint: guard.endpoint.trim(),
					policies: guard.policies,
					analyzeText: cleanEmpty({
						severityThreshold: guard.severityThreshold.trim()
							? Number(guard.severityThreshold)
							: undefined,
						apiVersion: guard.analyzeApiVersion.trim() || undefined,
						blocklistNames: commaList(guard.blocklistNames),
						haltOnBlocklistHit: guard.haltOnBlocklistHit || undefined
					}),
					detectJailbreak: guard.detectJailbreak
						? cleanEmpty({
								apiVersion: guard.jailbreakApiVersion.trim() || undefined
							})
						: undefined
				})
			});
	}
}

function remoteValue(guard: RemoteGuardDraftBase) {
	return {
		failureMode: guard.failureMode === 'failClosed' ? undefined : guard.failureMode,
		action: guard.action === 'reject' ? undefined : guard.action
	};
}

function buildBuiltinGuard(guard: BuiltinGuardDraft): GuardObject {
	const rules = [...guard.builtins.map(builtin => ({ builtin }))];
	return withRejection(guard, {
		regex: {
			action: guard.action,
			rules
		}
	});
}

function buildRegexGuard(guard: RegexGuardDraft): GuardObject {
	return withRejection(guard, {
		regex: {
			action: guard.action,
			rules: guard.patterns
				.filter(pattern => pattern.trim())
				.map(pattern => ({ pattern: pattern.trim() }))
		}
	});
}

function withRejection(guard: GuardDraftBase, value: Record<string, unknown>): GuardObject {
	return cleanEmpty({
		...value,
		rejection:
			guard.rejectionStatus.trim() || guard.rejectionBody.trim()
				? {
						status: guard.rejectionStatus.trim() ? Number(guard.rejectionStatus) : undefined,
						body: guard.rejectionBody.trim() || undefined
					}
				: undefined
	}) as GuardObject;
}

function emptyGuardDraft(kind: GuardKind = 'builtin'): SupportedGuardDraft {
	const base = { kind, rejectionStatus: '', rejectionBody: '' };
	const remote = { ...base, failureMode: 'failClosed', action: 'reject' } as const;
	switch (kind) {
		case 'builtin':
			return { ...base, kind, action: 'reject', builtins: ['email'] };
		case 'regex':
			return { ...base, kind, action: 'reject', patterns: [''] };
		case 'webhook':
			return { ...remote, kind, target: '' };
		case 'openAIModeration':
			return { ...remote, kind, model: '' };
		case 'bedrockGuardrails':
			return {
				...remote,
				kind,
				guardrailIdentifier: '',
				guardrailVersion: '',
				region: ''
			};
		case 'googleModelArmor':
			return { ...remote, kind, templateId: '', projectId: '', location: '' };
		case 'azureContentSafety':
			return {
				...remote,
				kind,
				endpoint: '',
				severityThreshold: '',
				analyzeApiVersion: '',
				blocklistNames: '',
				haltOnBlocklistHit: false,
				detectJailbreak: false,
				jailbreakApiVersion: ''
			};
	}
}

function validateDraft(draft: GuardrailDraft, t: Translate) {
	const guards = [...draft.request, ...draft.response];
	for (const guard of guards) {
		if (guard.kind === 'unsupported') continue;
		if (guard.kind === 'builtin' && guard.builtins.length === 0) {
			return t(
				'guardrails.validate.builtinNeedsDetector',
				'Each built-in detector guard needs at least one detector.'
			);
		}
		if (guard.kind === 'regex' && guard.patterns.every(pattern => !pattern.trim())) {
			return t(
				'guardrails.validate.regexNeedsPattern',
				'Each custom regex guard needs at least one pattern.'
			);
		}
		if (guard.kind === 'webhook' && !guard.target.trim())
			return t('guardrails.validate.webhookNeedsTarget', 'Webhook guards require a target.');
		if (
			guard.kind === 'bedrockGuardrails' &&
			(!guard.guardrailIdentifier.trim() || !guard.guardrailVersion.trim() || !guard.region.trim())
		)
			return t(
				'guardrails.validate.bedrockNeedsFields',
				'Bedrock guardrails require identifier, version, and region.'
			);
		if (guard.kind === 'googleModelArmor' && (!guard.templateId.trim() || !guard.projectId.trim()))
			return t(
				'guardrails.validate.googleNeedsFields',
				'Google Model Armor requires template ID and project ID.'
			);
		if (guard.kind === 'azureContentSafety' && !guard.endpoint.trim())
			return t(
				'guardrails.validate.azureNeedsEndpoint',
				'Azure Content Safety requires an endpoint.'
			);
		if (
			guard.kind === 'azureContentSafety' &&
			guard.severityThreshold.trim() &&
			(!Number.isInteger(Number(guard.severityThreshold)) ||
				Number(guard.severityThreshold) < 0 ||
				Number(guard.severityThreshold) > 6)
		) {
			return t(
				'guardrails.validate.azureThresholdRange',
				'Azure severity threshold must be an integer from 0 to 6.'
			);
		}
		if (
			guard.rejectionStatus.trim() &&
			(!Number.isInteger(Number(guard.rejectionStatus)) ||
				Number(guard.rejectionStatus) < 100 ||
				Number(guard.rejectionStatus) > 599)
		) {
			return t(
				'guardrails.validate.rejectionStatus',
				'Rejection status must be a valid HTTP status code.'
			);
		}
	}
	return null;
}

function valueRecord(value: unknown): Record<string, unknown> {
	return value && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

function targetToHost(value: unknown) {
	const target = valueRecord(value);
	if (typeof target.host === 'string') return target.host;
	if (typeof target.backend === 'string') return target.backend;
	return '';
}

function commaList(value: string) {
	const items = value
		.split(',')
		.map(item => item.trim())
		.filter(Boolean);
	return items.length ? items : undefined;
}

function guardKindLabel(kind: GuardDraft['kind'], t: Translate) {
	if (kind === 'unsupported') return t('guardrails.kind.unsupported', 'Unsupported guard');
	const option = requestGuardKinds.find(item => item.value === kind);
	return option ? t(option.labelKey, option.label) : kind;
}

function guardKindIcon(kind: GuardDraft['kind']) {
	if (kind === 'unsupported') return <Braces size={16} />;
	return requestGuardKinds.find(item => item.value === kind)?.icon ?? <ShieldCheck size={16} />;
}

function guardTypeHelp(phase: GuardPhase, help: SchemaHelp, t: Translate) {
	return help.definition(
		phase === 'request' ? 'RequestGuard' : 'ResponseGuard',
		t('guardrails.guardType.tooltipHelp', 'Select the guardrail integration or rule type to apply.')
	);
}

function guardDrawerIndex(value: string | null, phase: GuardPhase, guardCount: number) {
	if (!value) return null;
	const [valuePhase, rawIndex] = value.split(':');
	if (valuePhase !== phase || rawIndex === 'new') return null;
	const index = Number(rawIndex);
	return Number.isInteger(index) && index >= 0 && index < guardCount ? index : null;
}

function guardSummary(guard: GuardDraft, t: Translate) {
	if (guard.kind === 'unsupported')
		return t(
			'guardrails.summary.unsupported',
			'Raw guard YAML is preserved. Use Raw Configuration for unsupported edits.'
		);
	const rejection =
		'failureMode' in guard && guard.action === 'audit'
			? t('guardrails.summary.auditOnly', ' Audit only.')
			: guard.rejectionStatus.trim()
				? t('guardrails.summary.rejectsWith', ' Rejects with {status}.', {
						status: guard.rejectionStatus.trim()
					})
				: '';
	switch (guard.kind) {
		case 'builtin': {
			const count = guard.builtins.length;
			return (
				t('guardrails.summary.builtin', '{action} {count} built-in detector{plural}.', {
					action: guardActionLabel(guard.action, t),
					count,
					plural: count === 1 ? '' : 's'
				}) + rejection
			);
		}
		case 'regex': {
			const count = guard.patterns.filter(pattern => pattern.trim()).length;
			return (
				t('guardrails.summary.regex', '{action} {count} regex pattern{plural}.', {
					action: guardActionLabel(guard.action, t),
					count,
					plural: count === 1 ? '' : 's'
				}) + rejection
			);
		}
		case 'webhook':
			return guard.target.trim()
				? t('guardrails.summary.webhook', '{target} · {mode}.', {
						target: guard.target.trim(),
						mode:
							guard.failureMode === 'failOpen'
								? t('guardrails.remote.failOpenLabel', 'Fail open')
								: t('guardrails.remote.failClosedLabel', 'Fail closed')
					}) + rejection
				: t('guardrails.summary.webhookNotSet', 'Webhook target not set.') + rejection;
		case 'openAIModeration':
			return guard.model.trim()
				? t('guardrails.summary.openaiModel', 'Model {model}.', { model: guard.model.trim() }) +
						rejection
				: t('guardrails.summary.openaiDefault', 'Default moderation model.') + rejection;
		case 'bedrockGuardrails':
			return (
				[guard.guardrailIdentifier, guard.guardrailVersion, guard.region]
					.filter(Boolean)
					.join(' · ') ||
				t('guardrails.summary.bedrockNotSet', 'Bedrock guardrail details not set.')
			);
		case 'googleModelArmor':
			return (
				[guard.templateId, guard.projectId, guard.location].filter(Boolean).join(' · ') ||
				t('guardrails.summary.googleNotSet', 'Model Armor details not set.')
			);
		case 'azureContentSafety':
			return guard.endpoint.trim()
				? guard.detectJailbreak
					? t('guardrails.summary.azureWithJailbreak', '{endpoint} · jailbreak detection.', {
							endpoint: guard.endpoint.trim()
						}) + rejection
					: t('guardrails.summary.azureWithoutJailbreak', '{endpoint}.', {
							endpoint: guard.endpoint.trim()
						}) + rejection
				: t('guardrails.summary.azureNotSet', 'Azure endpoint not set.') + rejection;
	}
}

function guardActionLabel(action: RegexAction, t: Translate) {
	if (action === 'reject') return t('guardrails.summary.actionReject', 'Reject');
	if (action === 'mask') return t('guardrails.summary.actionMask', 'Mask');
	return t('guardrails.summary.actionAudit', 'Audit');
}
