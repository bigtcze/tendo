import { expect, type APIRequestContext } from '@playwright/test';

// Item and subject reads for specs that check persisted state through the API. Each helper takes the request client
// of the browser that owns the household, so the read uses that browser's session and never another household.

export type ServerItem = {
  id: string; title: string; attentionOn: string | null; attention: string; done: boolean; lastCompletedOn: string | null; responsibleUserId: string | null;
  recurrence: { intervalValue: number; intervalUnit: string; mode: string } | null;
};
export type ServerCompletion = { id: string; completedOn: string; cycleAttentionOn: string | null; nextAttentionOn: string | null; undoneAt: string | null; recurrence: unknown };

export async function serverItem(request: APIRequestContext, householdId: string, title: string, done = false): Promise<ServerItem> {
  const response = await request.get(`/api/v1/households/${householdId}/items?done=${done}`);
  expect(response.status()).toBe(200);
  const found = ((await response.json()) as { items: ServerItem[] }).items.find((i) => i.title === title);
  expect(found, `${title} on the server (done=${done})`).toBeDefined();
  return found!;
}

/** The household's linked person (name = login): the one subject the membership provisions, which the seeds leave in place. */
export async function linkedPersonId(request: APIRequestContext, householdId: string, login: string): Promise<string> {
  const response = await request.get(`/api/v1/households/${householdId}/subjects?archived=false`);
  expect(response.status()).toBe(200);
  const person = ((await response.json()) as { items: Array<{ id: string; name: string; type: string; linkedUserId: string | null }> }).items
    .find((subject) => subject.type === 'person' && subject.name === login && subject.linkedUserId !== null);
  expect(person, `${login} has a linked person in the household`).toBeDefined();
  return person!.id;
}

export async function serverCompletions(request: APIRequestContext, householdId: string, itemId: string): Promise<ServerCompletion[]> {
  const response = await request.get(`/api/v1/households/${householdId}/items/${itemId}/completions`);
  expect(response.status()).toBe(200);
  return ((await response.json()) as { items: ServerCompletion[] }).items;
}

// Anchors are chosen relative to the deterministic test date so fixed and fluid outcomes always differ.
// Date.UTC rolls invalid days over; plain date arithmetic on ISO dates stays in UTC so it never shifts a day.
export function addDays(isoDate: string, days: number): string {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

// The calendar date of the deterministic test clock (E2E_CLOCK_NOW) in Europe/Prague, the zone the seeded households use.
export function pragueDate(clockNow: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Prague' }).format(new Date(clockNow));
}

// A yearly anchor relative to the deterministic household date (`today`), well over a year in the past so the
// completion is late and fixed and fluid outcomes differ. Date.UTC rolls invalid days over, and 29 February is
// skipped so the anchor's month-day exists in every year.
export function yearlyAnchor(today: string): string {
  const [y, m, d] = today.split('-').map(Number);
  const anchor = new Date(Date.UTC(y - 2, m - 1, d + 15)).toISOString().slice(0, 10);
  return anchor.endsWith('-02-29') ? addDays(anchor, 1) : anchor;
}

export function addYearsClamped(isoDate: string, years: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const last = new Date(Date.UTC(y + years, m, 0)).getUTCDate();
  return `${y + years}-${String(m).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}
