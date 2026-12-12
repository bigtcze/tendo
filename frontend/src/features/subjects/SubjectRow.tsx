import { useContext, useRef } from 'react';
import { NavLink } from '../../app/NavLink';
import { HouseholdNavigationContext } from '../../app/HouseholdNavigation';
import { ActionMenu, BUSY_LOOK, type ActionMenuAction } from '../../app/ActionMenu';
import { Button } from '../../components/ui/button';
import { SubjectEditDialog } from './SubjectEditDialog';
import { SubjectTypeIcon } from './SubjectTypeIcon';
import type { Member } from '../members/membersApi';
import { typeLabelKey } from './SubjectForm';
import type { SubjectValues, SubmitOutcome } from './SubjectForm';
import type { MessageKey } from '../../i18n';
import { isMemberPerson, type Editing } from './subjectsModel';
import type { Subject } from './subjectsApi';
import type { MemberPersonTransferApi } from './useMemberPersonTransfer';

/** The name area is the row's primary link: the whole name, tile and metadata line is one target of at least 44 px. */
const IDENTITY = 'flex min-h-11 min-w-0 grow items-center gap-3 rounded-lg py-1 text-left';
const LINK = `${IDENTITY} transition-colors hover:bg-sand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus ${BUSY_LOOK}`;
const NAME = 'text-row-title font-semibold leading-snug text-ink [overflow-wrap:anywhere]';
// Phones: the type sits under the name. From sm the type is its own aligned column beside the name.
const TEXT = 'flex min-w-0 grow flex-col sm:grid sm:grid-cols-[minmax(0,1fr)_minmax(0,11rem)] sm:items-center sm:gap-x-4';
// Inline flow like Home's row meta: the separator stays with the text it joins and every part shares one baseline.
const META = 'mt-0.5 block text-meta leading-snug text-muted sm:mt-0';
const SEPARATOR = 'select-none';

type Translate = (key: MessageKey, values?: Record<string, string>) => string;

/** The subject-type tile: a soft square with the real type glyph, decorative because the type is written beside it. */
function SubjectTile({ type }: { type: Subject['type'] }) {
  return <span aria-hidden="true" data-subject-icon={type}
    className="grid size-10 shrink-0 place-items-center rounded-xl bg-sand text-ink">
    <SubjectTypeIcon type={type} className="size-5" />
  </span>;
}

/** The name, the type and, for a member's own person, the canonical account link text, in one quiet metadata line. */
function SubjectText({ subject, member, memberPerson, t }: { subject: Subject; member?: Member; memberPerson: boolean; t: Translate }) {
  return <div className={TEXT}>
    <p data-subject-name className={NAME}>{subject.name}</p>
    <p className={META}>
      <span data-subject-type>{t(typeLabelKey(subject.type))}</span>
      {memberPerson ? <>
        {' '}<span aria-hidden="true" className={SEPARATOR}>·</span>{' '}
        <span data-subject-member className="min-w-0 [overflow-wrap:anywhere]">
          {member ? t('subjects.member.row', { login: member.login }) : t('subjects.member')}
        </span>
      </> : null}
    </p>
  </div>;
}

function rowActions(subject: Subject, memberPerson: boolean, t: Translate, onStartEditing: (subject: Subject) => void,
  onArchive: (subject: Subject, archived: boolean, undo: boolean) => void): ActionMenuAction[] {
  const actions: ActionMenuAction[] = [{ key: 'edit', label: t('subjects.edit'), run: () => onStartEditing(subject) }];
  // A member's own person cannot be archived while the member is in the household; only the edit dialog can rename it.
  if (!memberPerson) actions.push({ key: 'archive', label: t('subjects.archive'), run: () => onArchive(subject, true, false), separated: true });
  return actions;
}

/**
 * One flat row. The name area is the primary link to the subject's items; everything else (edit, archive) sits in the
 * row's menu. Archived rows keep their single Restore button and are not links, as their items live in the archive.
 * The trigger keeps the row's own focus key, so the list returns focus to it after the edit dialog closes.
 */
export function SubjectRow({ subject, editing, transfer, members, membersLoaded, showArchived, interactionLocked, t, yourEntry,
  onStartEditing, onArchive, onRestore, onSave, onCancelEditing }: {
  subject: Subject; editing: Editing | null; transfer: MemberPersonTransferApi; members: Member[]; membersLoaded: boolean;
  showArchived: boolean; interactionLocked: boolean; t: Translate;
  yourEntry?: string;
  onStartEditing: (subject: Subject) => void; onArchive: (subject: Subject, archived: boolean, undo: boolean) => void;
  onRestore: (subject: Subject, archived: boolean, undo: boolean) => void;
  onSave: (values: SubjectValues) => Promise<SubmitOutcome>; onCancelEditing: (id: string) => void;
}) {
  // The row's menu is not rendered while its editor is open, so this ref is only set on a row at rest. Focus returns to
  // the trigger after the editor closes through the list's focusKey (`data-focus="row:<id>"`), as it did for Edit.
  const menuRef = useRef<HTMLButtonElement>(null);
  const navigation = useContext(HouseholdNavigationContext);
  const memberPerson = isMemberPerson(subject);
  const member = memberPerson ? members.find((entry) => entry.userId === subject.linkedUserId) : undefined;
  if (editing && editing.subject.id === subject.id) {
    return <li className="min-w-0">
      <SubjectEditDialog subject={editing.subject} etag={editing.etag}
        conflict={editing.conflict} transfer={transfer} members={members} membersLoaded={membersLoaded} yourEntry={yourEntry}
        triggerRef={menuRef} t={t} onSave={onSave} onCancel={() => onCancelEditing(subject.id)} />
    </li>;
  }
  const text = <SubjectText subject={subject} member={member} memberPerson={memberPerson} t={t} />;
  return <li className="min-w-0">
    <div className="flex min-w-0 items-center gap-2 py-1">
      {showArchived || !navigation
        ? <div className={IDENTITY}><SubjectTile type={subject.type} />{text}</div>
        // No aria-label: the name is the visible text, so the accessible name still contains what sighted users read.
        : <NavLink href={`/items?subject=${encodeURIComponent(subject.id)}`} disabled={interactionLocked}
          onNavigate={() => navigation.actions.allItems(subject.id)} className={LINK}>
          <SubjectTile type={subject.type} />{text}
        </NavLink>}
      {showArchived ? <Button type="button" variant="quiet" size="small" data-focus={`row:${subject.id}`}
        aria-label={t('subjects.restore.label', { name: subject.name })} aria-disabled={interactionLocked}
        className={BUSY_LOOK} onClick={() => { if (!interactionLocked) onRestore(subject, false, false); }}>{t('subjects.restore')}</Button>
        : <ActionMenu compact align="end" label={t('subjects.actions.label', { name: subject.name })} busy={interactionLocked}
          triggerRef={menuRef} focusKey={`row:${subject.id}`}
          actions={rowActions(subject, memberPerson, t, onStartEditing, onArchive)} />}
    </div>
  </li>;
}
