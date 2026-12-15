import { useContext } from 'react';
import { HouseholdNavigationContext } from '../../app/HouseholdNavigation';
import { NavLink } from '../../app/NavLink';
import { ADMIN_ACCOUNTS_PATH, ADMIN_AI_APPS_PATH, ADMIN_HOUSEHOLDS_PATH } from '../../app/routes';
import { type MessageKey } from '../../i18n';
import { useTranslation } from 'react-i18next';

const LINK = 'flex min-h-11 min-w-11 items-center justify-center border-b-2 px-1 text-small transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus';
const CURRENT = `${LINK} border-accent font-semibold text-ink`;
const QUIET = `${LINK} border-transparent text-muted hover:text-ink`;

type Section = 'households' | 'accounts' | 'aiApps';
type SectionLink = {
  key: Section;
  href: string;
  run: 'adminHouseholds' | 'adminAccounts' | 'adminAiApps';
  label: MessageKey;
};

/** The installation-wide sections: three of them, all for the installation administrator alone. */
const SECTIONS: SectionLink[] = [
  { key: 'households', href: ADMIN_HOUSEHOLDS_PATH, run: 'adminHouseholds', label: 'admin.sections.households' },
  { key: 'accounts', href: ADMIN_ACCOUNTS_PATH, run: 'adminAccounts', label: 'admin.sections.accounts' },
  { key: 'aiApps', href: ADMIN_AI_APPS_PATH, run: 'adminAiApps', label: 'admin.sections.aiApps' },
];

/**
 * The Admin center's sections. Only the installation grant reaches them, and they never follow the household a screen
 * is showing; a household is managed on Members. Quiet links under the page title, never a framed tab strip.
 */
export function AdminSectionSwitcher({ current }: { current: Section }) {
  const { t } = useTranslation();
  const navigation = useContext(HouseholdNavigationContext);
  if (!navigation?.instanceAdmin) return null;

  return <nav aria-label={t('admin.sections.label')} className="mt-5 border-b border-line sm:mt-6">
    <ul className="flex flex-wrap gap-x-6 gap-y-1">
      {SECTIONS.map((section) => <li key={section.key}>
        <NavLink href={section.href} onNavigate={navigation.actions[section.run]}
          aria-current={current === section.key ? 'page' : undefined}
          className={current === section.key ? CURRENT : QUIET}>
          {t(section.label)}
        </NavLink>
      </li>)}
    </ul>
  </nav>;
}
