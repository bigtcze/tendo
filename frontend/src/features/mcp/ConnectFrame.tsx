import type { ReactNode } from 'react';
import { AUTH_TITLE_CLASS } from '../../app/Heading';
import { Layout } from '../../app/Layout';
import { NavLink } from '../../app/NavLink';
import { type ValuesFor, type MessageKey, translateMarked } from '../../i18n';
import { useTranslation } from 'react-i18next';

/** The auth-shell heading: centered like the sign-in and password-reset screens, and wrapping long client names. */
export const HEADING_CLASS = `${AUTH_TITLE_CLASS} [overflow-wrap:anywhere]`;

/**
 * A catalog sentence with its values filled in as nodes. Values come from the app or the client (a client name, a
 * login, a host), so each one is wrapped in `bdi`: its own text direction cannot reorder the sentence around it.
 */
export function Fill<K extends MessageKey>(props: { id: K } & (ValuesFor<K> extends Record<string, never> ? { values?: undefined } : { values: ValuesFor<K> })) {
  const { t } = useTranslation();
  const { id } = props;
  const values: Record<string, string> = props.values ?? {};
  // i18next fills each value with a private-use marker, which no catalog or client name contains; splitting on the
  // markers then wraps each value in its own `bdi` as nodes.
  const names = Object.keys(values);
  const marker = (name: string) => `\uE000${name}\uE001`;
  const filled = translateMarked(t, id, Object.fromEntries(names.map((name) => [name, marker(name)])));
  const parts = filled.split(/\uE000(\w+)\uE001/);
  return <>{parts.map((part, index) => {
    if (index % 2 === 0) return part;
    return <bdi key={index}>{values[part] ?? ''}</bdi>;
  })}</>;
}

/** The signed-out auth shell rhythm: a centered title, a sentence and a raised panel, like the password-reset screens. */
export function ConnectFrame({ heading, children }: { heading: ReactNode; children: ReactNode }) {
  return <Layout>
    <section className="settle mx-auto w-full max-w-md lg:mt-10">
      {heading}
      {children}
    </section>
  </Layout>;
}

/** Link back to Home; a plain click runs the caller's `onHome` move, the href keeps it a real link for assistive tech. */
export function ConnectHomeLink({ onHome }: { onHome: () => void }) {
  const { t } = useTranslation();
  return <NavLink
    href="/"
    onNavigate={onHome}
    className="inline-flex min-h-11 items-center rounded-xl px-3 text-small font-semibold text-muted hover:bg-sand hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
  >
    {t('nav.home')}
  </NavLink>;
}
