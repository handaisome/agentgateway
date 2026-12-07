import { Button, Dropdown, type MenuProps } from 'antd';
import { Check, Globe } from 'lucide-react';

import { Tooltip } from '@/components/Primitives';
import { type Lang, useI18n } from '@/i18n';

export function LanguageSwitcher() {
	const { lang, setLang, t } = useI18n();
	const items: MenuProps['items'] = (['zh', 'en'] as const).map(code => ({
		key: code,
		label: (
			<span className="lang-menu-item">
				{code === 'zh' ? '中文' : 'English'}
				{lang === code && <Check size={14} aria-hidden="true" />}
			</span>
		)
	}));
	const label = t('lang.switch', 'Switch language');
	return (
		<Dropdown
			trigger={['click']}
			menu={{ items, onClick: ({ key }) => setLang(key as Lang), selectedKeys: [lang] }}
		>
			<Tooltip content={label}>
				<Button aria-label={label} icon={<Globe size={18} />} />
			</Tooltip>
		</Dropdown>
	);
}
