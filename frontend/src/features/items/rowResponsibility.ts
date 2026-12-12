import type { Translate } from '../../i18n';
import type { Member } from '../members/membersApi';
import type { Subject } from '../subjects/subjectsApi';
import type { Item } from './itemsApi';

/**
 * Who looks after the row's item, in wording Home and All items share. Null means the line is not shown: until the
 * member list can name the person (when the caller gates on it), or when the subject already says it — a person
 * subject linked to that same member would only repeat the name.
 */
export function responsibilityText({
  item, subject, members, membersLoaded, userId, t,
}: {
  item: Item; subject: Subject | undefined; members: Member[]; membersLoaded: boolean; userId: string; t: Translate;
}): string | null {
  if (!item.responsibleUserId || !membersLoaded) return null;
  if (subject?.type === 'person' && subject.linkedUserId === item.responsibleUserId) return null;
  if (item.responsibleUserId === userId) return t('items.responsible.you');
  const login = members.find((entry) => entry.userId === item.responsibleUserId)?.login ?? t('items.responsible.unknown');
  return t('items.responsible.read', { name: login });
}
