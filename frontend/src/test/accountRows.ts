import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

/** The account row whose data carries this login: a list row on a household, a table row in the account directory. */
export function rowOf(login: string): HTMLElement {
  const rows = screen.getByRole('main').querySelectorAll('li[data-account-id], tr[data-install-directory-id]');
  return [...rows].find((row) => row.querySelector('[data-account-login], [data-install-login]')?.textContent === login) as HTMLElement;
}

/**
 * The row's menu trigger: the one button that controls the row's panel. Found by `aria-controls`, because once the menu
 * is open its action rows are buttons too, so a role query for "the row's button" would match several.
 */
export function menuTriggerOf(login: string): HTMLElement {
  const trigger = rowOf(login).querySelector<HTMLElement>('button[aria-controls]');
  if (!trigger) throw new Error(`No actions menu on the row for ${login}`);
  return trigger;
}

/**
 * Opens the row's actions menu if it is closed, and returns the menu's panel of rows. The panel is the one the trigger
 * controls, so the lookup does not depend on the localized "Actions for {login}" name.
 */
export async function openMenu(login: string): Promise<HTMLElement> {
  const trigger = menuTriggerOf(login);
  if (trigger.getAttribute('aria-expanded') !== 'true') await userEvent.click(trigger);
  return within(rowOf(login)).getByRole('group');
}

/**
 * The named action in the row's menu, opening the menu first. The panel is hidden until opened, so a row action is only
 * reachable through this helper: a test that reads a row action must open its menu first.
 */
export async function rowAction(login: string, action: string): Promise<HTMLElement> {
  return within(await openMenu(login)).getByRole('button', { name: action });
}

/** Chooses the named row action: opens the menu, then clicks the action. */
export async function chooseRowAction(login: string, action: string): Promise<void> {
  await userEvent.click(await rowAction(login, action));
}
