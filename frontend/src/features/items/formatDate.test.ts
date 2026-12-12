import { describe, expect, it } from 'vitest';
import { formatAttentionDate, formatDate, formatRelativeAttention, nonBreaking } from './formatDate';
import { cs } from '../../i18n/cs';
import { en } from '../../i18n/en';
import type { MessageKey, Translate } from '../../i18n';

const NBSP = '\u00a0';

// The translator the helper receives, built on the shipped catalogues so the test pins the real wording.
function translatorFor(catalog: Record<string, string>): Translate {
  return (key: MessageKey, values?: Record<string, string>) => Object.entries(values ?? {}).reduce(
    (text, [name, value]) => text.replace(`{${name}}`, value),
    catalog[key],
  );
}
const translateEn = translatorFor(en);
const translateCs = translatorFor(cs);

describe('formatRelativeAttention', () => {
  // The business day is 2026-01-15; distances are calendar days from it, read in UTC.
  it.each([
    { value: '2026-01-15', english: 'Today', czech: 'Dnes' },
    { value: '2026-01-16', english: 'Tomorrow', czech: 'Zítra' },
    { value: '2026-01-14', english: 'Yesterday', czech: 'Včera' },
    { value: '2026-01-18', english: 'In 3 days', czech: 'Za 3 dny' },
    { value: '2026-01-12', english: '3 days ago', czech: 'Před 3 dny' },
    { value: '2026-01-21', english: 'In 6 days', czech: 'Za 6 dní' },
    { value: '2026-01-09', english: '6 days ago', czech: 'Před 6 dny' },
  ])('reads a date inside the six-day window as a phrase ($value)', ({ value, english, czech }) => {
    expect(formatRelativeAttention(value, '2026-01-15', 'en', translateEn, true)).toBe(nonBreaking(english));
    expect(formatRelativeAttention(value, '2026-01-15', 'cs', translateCs, true)).toBe(nonBreaking(czech));
  });

  it('switches to the date one day beyond the window, on both sides', () => {
    // Seven days ahead is the bare date; seven days back is the "Since" wording for an open needs-attention item.
    expect(formatRelativeAttention('2026-01-22', '2026-01-15', 'en', translateEn, true)).toBe(`Jan${NBSP}22`);
    expect(formatRelativeAttention('2026-01-08', '2026-01-15', 'en', translateEn, true)).toBe(nonBreaking('Since Jan 8'));
    expect(formatRelativeAttention('2026-01-08', '2026-01-15', 'cs', translateCs, true)).toBe(nonBreaking(translateCs('items.needsSinceCompact', { date: '8. 1.' })));
  });

  it('never says "since" for a past date unless the item needs attention', () => {
    // Paused, waiting and in-progress items keep the bare date: "paused since" would claim a fact the data lacks.
    expect(formatRelativeAttention('2026-01-08', '2026-01-15', 'en', translateEn, false)).toBe(`Jan${NBSP}8`);
    expect(formatRelativeAttention('2026-01-08', '2026-01-15', 'cs', translateCs, false)).toBe(`8.${NBSP}1.`);
    expect(formatRelativeAttention('2025-11-18', '2026-01-15', 'en', translateEn, false)).toBe(`Nov${NBSP}18,${NBSP}2025`);
  });

  it('counts across a year boundary from the business day', () => {
    expect(formatRelativeAttention('2027-01-02', '2026-12-28', 'en', translateEn, true)).toBe(nonBreaking('In 5 days'));
    expect(formatRelativeAttention('2026-12-27', '2027-01-02', 'en', translateEn, true)).toBe(nonBreaking('6 days ago'));
  });

  it('never uses the word overdue', () => {
    for (const value of ['2025-11-18', '2026-01-02', '2026-01-08']) {
      expect(formatRelativeAttention(value, '2026-01-15', 'en', translateEn, true)).not.toMatch(/overdue/i);
      expect(formatRelativeAttention(value, '2026-01-15', 'cs', translateCs, true)).not.toMatch(/po termínu|overdue/i);
    }
  });
});

describe('formatAttentionDate', () => {
  it('omits the year within the server evaluation year', () => {
    expect(formatAttentionDate('2026-03-01', '2026-01-15', 'en')).toBe(`Mar${NBSP}1`);
    expect(formatAttentionDate('2026-03-01', '2026-01-15', 'cs')).toBe(`1.${NBSP}3.`);
  });

  it('retains the year across the household year boundary', () => {
    expect(formatAttentionDate('2027-01-01', '2026-12-31', 'en')).toBe(`Jan${NBSP}1,${NBSP}2027`);
    expect(formatAttentionDate('2027-01-01', '2026-12-31', 'cs')).toBe(`1.${NBSP}1.${NBSP}2027`);
  });
});

describe('non-breaking dates', () => {
  // A date that splits across two lines ("14 May" / "2026") is a real defect in rows and the Members list.
  it('joins every part of a formatted date with a no-break space', () => {
    expect(formatDate('2026-05-14', 'en')).toBe(`May${NBSP}14,${NBSP}2026`);
    expect(formatDate('2026-05-14', 'cs')).toBe(`14.${NBSP}5.${NBSP}2026`);
    expect(formatDate('2026-05-14', 'en')).not.toContain(' ');
    expect(formatDate('2026-05-14', 'cs')).not.toContain(' ');
  });

  it('leaves already single words alone', () => {
    expect(nonBreaking('14 May 2026')).toBe(`14${NBSP}May${NBSP}2026`);
    expect(nonBreaking('2026')).toBe('2026');
  });
});
