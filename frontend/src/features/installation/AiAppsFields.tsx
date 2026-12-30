import { useId, type FormEvent, type RefObject } from 'react';
import { Button } from '../../components/ui/button';
import { Notice } from '../../components/ui/notice';
import { Switch } from '../../components/ui/switch';
import type { Translate, PlainKey } from '../../i18n';
import type { AiAppsAccess, PermissionsUpdate, PersonalPermissions } from './aiAppsApi';
import type { VersionedForm, VersionedOutcome } from './useVersionedForm';

const ACCESS: { scope: AiAppsAccess; label: PlainKey; hint: PlainKey }[] = [
  { scope: 'tendo:read', label: 'aiApps.access.read', hint: 'aiApps.access.readHint' },
  { scope: 'tendo:write', label: 'aiApps.access.write', hint: 'aiApps.access.writeHint' },
];

const CONTROL = 'mt-0.5 size-5 shrink-0 accent-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus';

/**
 * Read and change as two checkboxes: change does not include reading, so neither implies the other. The legend and
 * the hint say whose default this is.
 */
export function AccessChoice({ uid, legend, hint, chosen, missing, disabled, firstRef, onToggle, t }: {
  uid: string;
  legend: string;
  hint: string;
  chosen: AiAppsAccess[];
  missing: boolean;
  disabled: boolean;
  firstRef: RefObject<HTMLInputElement | null>;
  onToggle: (scope: AiAppsAccess, on: boolean) => void;
  t: Translate;
}) {
  const hintId = `${uid}-access-hint`;
  const errorId = `${uid}-access-error`;
  return <fieldset className="min-w-0 border-t border-line pt-6" aria-describedby={missing ? `${hintId} ${errorId}` : hintId}>
    <legend className="float-left w-full text-body font-semibold text-ink">{legend}</legend>
    <p id={hintId} className="clear-left max-w-prose pt-1 text-small text-muted">{hint}</p>
    <ul className="mt-2 min-w-0">
      {ACCESS.map((option, index) => <li key={option.scope} className="min-w-0">
        <label className="flex min-h-11 min-w-0 cursor-pointer items-start gap-3 py-2">
          <input type="checkbox" ref={index === 0 ? firstRef : undefined} disabled={disabled}
            checked={chosen.includes(option.scope)} aria-invalid={missing || undefined}
            aria-describedby={missing ? errorId : undefined}
            onChange={(event) => onToggle(option.scope, event.currentTarget.checked)}
            className={CONTROL} />
          <span className="min-w-0 break-words">
            <span className="block text-body text-ink">{t(option.label)}</span>
            <span className="block text-small text-muted">{t(option.hint)}</span>
          </span>
        </label>
      </li>)}
    </ul>
    {missing ? <p id={errorId} role="alert" className="mt-1 text-small text-danger">{t('aiApps.access.missing')}</p> : null}
  </fieldset>;
}

/**
 * One radio option row in the same shape as a checkbox row: the whole row is the target. The label alone names the
 * option and the line on what it means describes it, so a screen reader says the name first and the explanation after.
 */
function ChoiceOption({ name, checked, disabled, label, hint, onChoose }: {
  name: string;
  checked: boolean;
  disabled: boolean;
  label: string;
  hint?: string;
  onChoose: () => void;
}) {
  const id = useId();
  return <li className="min-w-0">
    <label className="flex min-h-11 min-w-0 cursor-pointer items-start gap-3 py-2">
      <input type="radio" name={name} checked={checked} disabled={disabled} onChange={onChoose}
        aria-labelledby={`${id}-name`} aria-describedby={hint ? `${id}-hint` : undefined} className={CONTROL} />
      <span className="min-w-0 break-words">
        <span id={`${id}-name`} className="block text-body text-ink">{label}</span>
        {hint ? <span id={`${id}-hint`} className="block text-small text-muted">{hint}</span> : null}
      </span>
    </label>
  </li>;
}

/**
 * One radio choice: a legend, an optional line on what it decides, an optional line on what applies now, the options
 * and a refusal said under them.
 */
export function RadioChoice<V extends string>({ name, legend, hint, status, options, chosen, disabled, onChoose, error = null, fieldsetRef }: {
  name: string;
  legend: string;
  hint?: string;
  status?: string;
  options: { value: V; label: string; hint?: string }[];
  chosen: V;
  disabled: boolean;
  onChoose: (value: V) => void;
  error?: string | null;
  fieldsetRef?: RefObject<HTMLFieldSetElement | null>;
}) {
  const hintId = `${name}-hint`;
  const statusId = `${name}-status`;
  const errorId = `${name}-error`;
  const described = [hint ? hintId : null, status ? statusId : null, error ? errorId : null].filter(Boolean).join(' ') || undefined;
  return <fieldset ref={fieldsetRef} className="min-w-0" aria-describedby={described} aria-invalid={error ? true : undefined}>
    <legend className="float-left w-full text-body font-semibold text-ink">{legend}</legend>
    {hint ? <p id={hintId} className="clear-left max-w-prose pt-1 text-small text-muted">{hint}</p> : null}
    {status ? <p id={statusId} data-permission-now className="clear-left max-w-prose break-words pt-2 text-small font-semibold text-ink">{status}</p> : null}
    <ul className="clear-left mt-2 min-w-0">
      {options.map((option) => <ChoiceOption key={option.value} name={name} checked={chosen === option.value}
        disabled={disabled} label={option.label} hint={option.hint} onChoose={() => onChoose(option.value)} />)}
    </ul>
    {error ? <p id={errorId} role="alert" className="mt-1 text-small text-danger">{error}</p> : null}
  </fieldset>;
}

export type Permission = keyof PermissionsUpdate;
export type PermissionValue = PermissionsUpdate[Permission];
type Effective = PersonalPermissions[Permission]['effective'];
type Source = PersonalPermissions[Permission]['source'];

const PERMISSIONS: { key: Permission; label: PlainKey; hint: PlainKey }[] = [
  { key: 'read', label: 'aiApps.access.read', hint: 'aiApps.access.readHint' },
  { key: 'write', label: 'aiApps.access.write', hint: 'aiApps.access.writeHint' },
];
const VALUES: { value: PermissionValue; label: PlainKey }[] = [
  { value: 'inherit', label: 'aiApps.permission.inherit' },
  { value: 'allow', label: 'aiApps.permission.allow' },
  { value: 'deny', label: 'aiApps.permission.deny' },
];
const EFFECTIVE: Record<Effective, PlainKey> = { allow: 'aiApps.permission.allowed', deny: 'aiApps.permission.denied' };
const SOURCE: Record<Source, PlainKey> = {
  instance: 'aiApps.permission.source.instance',
  household: 'aiApps.permission.source.household',
  personal: 'aiApps.permission.source.personal',
};

/**
 * Read and change, each Inherit, Allow or Deny, saved together. Above each choice stands what applies now and which
 * level decides it, both as the server last answered, never worked out from the unsaved choice.
 */
export function PermissionsForm({ labelledBy, form, now, choiceHint, instanceSource = 'aiApps.permission.source.instance', errorsOnly = false, t }: {
  labelledBy: string;
  form: Pick<VersionedForm<unknown, PermissionsUpdate>, 'draft' | 'saving' | 'outcome' | 'edit' | 'save'>;
  now: (permission: Permission) => { effective: Effective; source: Source };
  choiceHint: (permission: Permission, value: PermissionValue) => string | undefined;
  /** The instance-level line. An account screen passes its own, since its instance level includes the account's override. */
  instanceSource?: PlainKey;
  /** The screen's own notice host says what was saved. */
  errorsOnly?: boolean;
  t: Translate;
}) {
  const uid = useId();
  const { draft, saving, outcome } = form;
  if (!draft) return null;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void form.save();
  }

  return <form aria-labelledby={labelledBy} noValidate onSubmit={submit} className="mt-6 grid gap-6">
    <div className="grid gap-6 sm:grid-cols-2">
      {PERMISSIONS.map(({ key, label, hint }) => {
        const { effective, source } = now(key);
        return <RadioChoice key={key} name={`${uid}-${key}`} legend={t(label)} hint={t(hint)}
          status={`${t(EFFECTIVE[effective])} ${t(source === 'instance' ? instanceSource : SOURCE[source])}`}
          options={VALUES.map((option) => ({ value: option.value, label: t(option.label), hint: choiceHint(key, option.value) }))}
          chosen={draft[key]} disabled={saving}
          onChoose={(value) => form.edit((current) => ({ ...current, [key]: value }))} />;
      })}
    </div>
    <OutcomeHosts outcome={outcome} errorsOnly={errorsOnly} t={t} />
    <Button type="submit" disabled={saving} className="w-full sm:w-auto sm:justify-self-start">
      {saving ? t('aiApps.saving') : t('aiApps.save')}
    </Button>
  </form>;
}

/** Both outcome hosts stay mounted, so a message is never inserted into a live region that did not exist yet. */
export function OutcomeHosts({ outcome, errorsOnly = false, t }: { outcome: VersionedOutcome; errorsOnly?: boolean; t: Translate }) {
  return <>
    <div role="alert" className="empty:contents">
      {outcome?.tone === 'error' ? <Notice tone="error" role={null}>{t(outcome.key)}</Notice> : null}
    </div>
    {errorsOnly ? null : <div role="status" aria-live="polite" aria-atomic="true" className="empty:contents">
      {outcome && outcome.tone !== 'error'
        ? <Notice tone={outcome.tone} role={null}>{t(outcome.key)}</Notice>
        : null}
    </div>}
  </>;
}

/** A setting row: the switch, its name and one sentence on what it does; the switch and its name are both targets. */
export function SettingSwitch({ id, label, hint, checked, disabled, busy = false, onChange }: {
  id: string;
  label: string;
  hint: string;
  checked: boolean;
  disabled: boolean;
  /** A save is out: focus stays on the switch, which refuses a second change. */
  busy?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return <div className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 border-t border-line pt-6">
    <Switch id={id} checked={checked} disabled={disabled} busy={busy} onCheckedChange={onChange} aria-describedby={`${id}-hint`} />
    <div className="min-w-0 pt-2.5">
      <label htmlFor={id} className="cursor-pointer break-words text-body font-semibold text-ink">{label}</label>
      <p id={`${id}-hint`} className="mt-1 max-w-prose text-small text-muted">{hint}</p>
    </div>
  </div>;
}
