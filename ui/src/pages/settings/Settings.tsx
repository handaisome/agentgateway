import { Link, Outlet, useRouterState } from '@tanstack/react-router';
import { Menu } from 'antd';

import { useI18n } from '@/i18n';

// `labelKey` keeps the constant usable outside of React (main.tsx redirects by `to`
// only); `label` stays as the English fallback rendered via `t(labelKey, label)`.
export const settingsTabs = [
	{ to: '/settings/ui', label: 'UI', labelKey: 'settings.tabs.ui' },
	{
		to: '/settings/observability',
		label: 'Observability',
		labelKey: 'settings.tabs.observability'
	}
] as const;

export function SettingsLayout() {
	const { t } = useI18n();
	const pathname = useRouterState({ select: state => state.location.pathname });
	const active = settingsTabs.find(tab => pathname.endsWith(tab.to));
	return (
		<div className="settings-layout">
			<nav
				className="settings-nav nav-list"
				aria-label={t('settings.layout.ariaLabel', 'Settings')}
			>
				<Menu
					mode="inline"
					inlineIndent={9}
					selectedKeys={active ? [active.to] : []}
					items={[
						{
							type: 'group',
							key: 'settings',
							label: t('settings.layout.group', 'Settings'),
							children: settingsTabs.map(tab => ({
								key: tab.to,
								label: <Link to={tab.to}>{t(tab.labelKey, tab.label)}</Link>
							}))
						}
					]}
				/>
			</nav>
			<div className="settings-content">
				<Outlet />
			</div>
		</div>
	);
}
