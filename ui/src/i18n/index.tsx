import { ConfigProvider } from 'antd';
import enUS from 'antd/locale/en_US';
import zhCN from 'antd/locale/zh_CN';
import dayjs from 'dayjs';
import 'dayjs/locale/zh-cn';
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useState
} from 'react';

import { zh } from '@/i18n/zh';

export type Lang = 'zh' | 'en';

const STORAGE_KEY = 'agentgateway-lang';

/** Default UI language is Chinese; English is available via the language switcher. */
export const DEFAULT_LANG: Lang = 'zh';

export type InterpolationVars = Record<string, string | number>;

export function interpolate(template: string, vars?: InterpolationVars): string {
	if (!vars) return template;
	return template.replace(/\{(\w+)\}/g, (match, key: string) =>
		key in vars ? String(vars[key]) : match
	);
}

export interface I18nValue {
	lang: Lang;
	setLang: (lang: Lang) => void;
	/**
	 * Translate a string. `key` looks up the active-language dictionary (zh);
	 * `fallback` is the original English text and is returned for `en` or any
	 * untranslated key, so pages can migrate incrementally.
	 */
	t: (key: string, fallback: string, vars?: InterpolationVars) => string;
}

const I18nContext = createContext<I18nValue | null>(null);

function initialLang(): Lang {
	// Build-time override, e.g. VITE_UI_LANG=en for the English e2e suite or
	// kiosk deployments; wins over the stored preference.
	const forced = import.meta.env.VITE_UI_LANG;
	if (forced === 'zh' || forced === 'en') return forced;
	try {
		const stored = localStorage.getItem(STORAGE_KEY);
		if (stored === 'zh' || stored === 'en') return stored;
	} catch {
		// localStorage unavailable (e.g. SSR/tests); fall through to default.
	}
	return DEFAULT_LANG;
}

export function I18nProvider({ children }: { children: ReactNode }) {
	const [lang, setLangState] = useState<Lang>(initialLang);

	const setLang = useCallback((next: Lang) => {
		setLangState(next);
		try {
			localStorage.setItem(STORAGE_KEY, next);
		} catch {
			// Persistence is best-effort.
		}
	}, []);

	useEffect(() => {
		document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
		dayjs.locale(lang === 'zh' ? 'zh-cn' : 'en');
	}, [lang]);

	const t = useCallback(
		(key: string, fallback: string, vars?: InterpolationVars) => {
			if (lang === 'zh') {
				const translated = zh[key];
				if (translated) return interpolate(translated, vars);
			}
			return interpolate(fallback, vars);
		},
		[lang]
	);

	const value = useMemo(() => ({ lang, setLang, t }), [lang, setLang, t]);

	return (
		<I18nContext.Provider value={value}>
			{/* Nested ConfigProviders merge, so the theme ConfigProvider inside
			    ThemeProvider keeps its theme while inheriting this locale. */}
			<ConfigProvider locale={lang === 'zh' ? zhCN : enUS}>{children}</ConfigProvider>
		</I18nContext.Provider>
	);
}

export function useI18n(): I18nValue {
	const ctx = useContext(I18nContext);
	if (!ctx) throw new Error('useI18n must be used inside I18nProvider');
	return ctx;
}
