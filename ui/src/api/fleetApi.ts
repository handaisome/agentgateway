// Client for the A2A fleet control plane (registry) and the A2A data path
// (gateway routes / runner endpoints). Used by the Fleet Playground page.

export type FleetAgentStatus = 'online' | 'draining' | 'paused' | 'offline';

export type FleetAgent = {
	id: string;
	name: string;
	site: string;
	endpoint: string;
	capabilities: string[];
	status: FleetAgentStatus;
	busyTasks: number;
	capacity: number;
	message?: string;
	registeredAt: string;
	lastHeartbeat: string;
	leaseExpires: string;
	drainedAt?: string;
	/** true for operator-registered external agents (no runner, lease-exempt) */
	static?: boolean;
	reachable?: boolean;
	probedAt?: string;
	routePath: string;
	entryUrl?: string;
	a2aUrl?: string;
};

export type A2aTaskState =
	| 'submitted'
	| 'working'
	| 'input-required'
	| 'completed'
	| 'canceled'
	| 'failed'
	| 'rejected'
	| 'auth-required'
	| (string & {});

export type A2aTask = {
	kind?: string;
	id: string;
	contextId?: string;
	status?: {
		state: A2aTaskState;
		message?: { parts?: { kind?: string; text?: string }[] };
		timestamp?: string;
	};
	artifacts?: { artifactId: string; name?: string; parts?: { kind?: string; text?: string }[] }[];
};

export type A2aSkill = {
	id: string;
	name?: string;
	description?: string;
	tags?: string[];
	examples?: string[];
};

export type A2aCard = {
	protocolVersion?: string;
	name?: string;
	description?: string;
	url?: string;
	version?: string;
	skills?: A2aSkill[];
};

export class FleetApiError extends Error {
	status: number;
	constructor(status: number, message: string) {
		super(message);
		this.status = status;
	}
}

function trimBase(base: string) {
	return base.replace(/\/+$/, '');
}

async function parseError(response: Response) {
	let detail = '';
	try {
		detail = (await response.text()).slice(0, 300);
	} catch {
		// body already consumed or unreadable
	}
	return new FleetApiError(
		response.status,
		`HTTP ${response.status}${detail ? `: ${detail}` : ''}`
	);
}

async function jsonFetch(url: string, init?: RequestInit, token?: string): Promise<Response> {
	const headers = new Headers(init?.headers);
	if (token) headers.set('Authorization', `Bearer ${token}`);
	return fetch(url, {
		...init,
		headers,
		cache: 'no-store',
		signal: AbortSignal.timeout(8_000)
	});
}

// ---------- registry API ----------

export type AgentFilters = { site?: string; capability?: string; status?: string };

export async function listAgents(
	registryBase: string,
	token: string,
	filters: AgentFilters = {}
): Promise<FleetAgent[]> {
	const params = new URLSearchParams();
	if (filters.site) params.set('site', filters.site);
	if (filters.capability) params.set('capability', filters.capability);
	if (filters.status) params.set('status', filters.status);
	const qs = params.toString();
	const response = await jsonFetch(
		`${trimBase(registryBase)}/v1/agents${qs ? `?${qs}` : ''}`,
		undefined,
		token || undefined
	);
	if (!response.ok) throw await parseError(response);
	const data = (await response.json()) as { agents?: FleetAgent[] };
	return data.agents ?? [];
}

// ---------- registry management APIs (operator actions; need the token) ----------

async function agentAction(
	registryBase: string,
	token: string,
	suffix: string,
	method: 'POST' | 'DELETE'
): Promise<FleetAgent> {
	const response = await jsonFetch(
		`${trimBase(registryBase)}/v1/agents/${suffix}`,
		{ method },
		token
	);
	if (!response.ok) throw await parseError(response);
	return (await response.json()) as FleetAgent;
}

/** Take an agent out of rotation (discovery + gateway route). A live runner
 * keeps heartbeating but stays paused until resumed. */
export function pauseAgent(registryBase: string, token: string, id: string): Promise<FleetAgent> {
	return agentAction(registryBase, token, `${encodeURIComponent(id)}/pause`, 'POST');
}

/** Put a paused agent back into rotation (re-enters discovery, route re-pushed). */
export function resumeAgent(registryBase: string, token: string, id: string): Promise<FleetAgent> {
	return agentAction(registryBase, token, `${encodeURIComponent(id)}/resume`, 'POST');
}

/** Remove an agent from the fleet. A live runner re-registers on its next
 * heartbeat — only meaningful for stopped runners / zombie inventory entries. */
export function deregisterAgent(
	registryBase: string,
	token: string,
	id: string
): Promise<FleetAgent> {
	return agentAction(registryBase, token, encodeURIComponent(id), 'DELETE');
}

export type StaticAgentInput = {
	id: string;
	name?: string;
	site?: string;
	endpoint: string;
	capabilities?: string[];
};

/** Register an externally-running A2A agent (no runner process; lease-exempt:
 * it stays online until paused/deregistered). Runner-managed ids are rejected
 * by the registry (mutual exclusion). */
export async function addStaticAgent(
	registryBase: string,
	token: string,
	input: StaticAgentInput
): Promise<FleetAgent> {
	const response = await jsonFetch(
		`${trimBase(registryBase)}/v1/static-agents`,
		{
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(input)
		},
		token
	);
	if (!response.ok) throw await parseError(response);
	return (await response.json()) as FleetAgent;
}

// ---------- A2A data path (gateway route or direct runner) ----------

let rpcSeq = 0;

export async function a2aRpc<T>(
	baseUrl: string,
	method: string,
	params: Record<string, unknown>,
	token?: string
): Promise<T> {
	const response = await jsonFetch(
		`${trimBase(baseUrl)}/`,
		{
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				jsonrpc: '2.0',
				id: ++rpcSeq,
				method,
				params
			})
		},
		token
	);
	if (!response.ok) throw await parseError(response);
	const envelope = (await response.json()) as {
		result?: T;
		error?: { code: number; message: string };
	};
	if (envelope.error) throw new FleetApiError(envelope.error.code, envelope.error.message);
	return envelope.result as T;
}

export async function fetchAgentCard(baseUrl: string, token?: string): Promise<A2aCard> {
	const response = await jsonFetch(
		`${trimBase(baseUrl)}/.well-known/agent-card.json`,
		undefined,
		token
	);
	if (!response.ok) throw await parseError(response);
	return (await response.json()) as A2aCard;
}

export function messageSend(
	baseUrl: string,
	skill: string,
	prompt: string,
	contextId?: string,
	token?: string
): Promise<A2aTask> {
	return a2aRpc<A2aTask>(
		baseUrl,
		'message/send',
		{
			message: {
				role: 'user',
				kind: 'message',
				messageId: `m-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
				parts: [{ kind: 'text', text: prompt }],
				...(contextId ? { contextId } : {})
			},
			...(skill ? { metadata: { skill } } : {})
		},
		token
	);
}

export function tasksGet(baseUrl: string, taskId: string, token?: string): Promise<A2aTask> {
	return a2aRpc<A2aTask>(baseUrl, 'tasks/get', { id: taskId }, token);
}

export function tasksCancel(baseUrl: string, taskId: string, token?: string): Promise<A2aTask> {
	return a2aRpc<A2aTask>(baseUrl, 'tasks/cancel', { id: taskId }, token);
}

export function isTerminalState(state: A2aTaskState | undefined): boolean {
	return (
		state === 'completed' || state === 'failed' || state === 'canceled' || state === 'rejected'
	);
}
