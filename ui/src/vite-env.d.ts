/// <reference types="vite/client" />

interface ImportMetaEnv {
	/**
	 * Absolute base URL of the agentgateway admin API, e.g. `http://gateway:15000`.
	 * Unset means same-origin (the API lives one level above the embedded UI).
	 * Used when the UI is deployed separately from the gateway; see
	 * examples/frontend-backend-split.
	 */
	readonly VITE_AGENTGATEWAY_API?: string;
	/** Router base path override, e.g. `/agentgateway` behind a reverse proxy. */
	readonly VITE_ROUTER_BASE_PATH?: string;
	/** Build-time language override (`zh`/`en`); wins over the stored preference. */
	readonly VITE_UI_LANG?: string;
}

interface ImportMeta {
	readonly env: ImportMetaEnv;
}
