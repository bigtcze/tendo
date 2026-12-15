import { describe, expect, it } from 'vitest';
import type { Member } from '../members/membersApi';
import type { Subject } from '../subjects/subjectsApi';
import type { Item } from './itemsApi';
import { responsibilityText } from './rowResponsibility';
import { createI18n } from '../../i18n';

// Real translations, so the assertions check the line that was chosen and the name it was given.
const translate = createI18n('en').t;

const USER = 'user-me';
const ANNA = 'user-anna';
const members = [{ userId: ANNA, login: 'anna_novak' }] as Member[];

function item(responsibleUserId: string | null): Item {
  return { responsibleUserId } as Item;
}

function subject(type: Subject['type'], linkedUserId: string | null): Subject {
  return { type, linkedUserId } as Subject;
}

describe('responsibilityText', () => {
  it('hides the line when a person subject is linked to the same member, since the name already says it', () => {
    expect(responsibilityText({
      item: item(ANNA), subject: subject('person', ANNA), members, membersLoaded: true, userId: USER, t: translate,
    })).toBeNull();
  });

  it('shows the line when a person subject is linked to a different member', () => {
    expect(responsibilityText({
      item: item(ANNA), subject: subject('person', 'user-someone-else'), members, membersLoaded: true, userId: USER, t: translate,
    })).toBe('Looked after by anna_novak');
  });

  it('shows the line for an unlinked subject, and for a subject that is not a person', () => {
    expect(responsibilityText({
      item: item(ANNA), subject: subject('person', null), members, membersLoaded: true, userId: USER, t: translate,
    })).toBe('Looked after by anna_novak');
    expect(responsibilityText({
      item: item(ANNA), subject: subject('vehicle', ANNA), members, membersLoaded: true, userId: USER, t: translate,
    })).toBe('Looked after by anna_novak');
  });
});
