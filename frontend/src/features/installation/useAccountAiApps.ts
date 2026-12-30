import { useCallback } from 'react';
import {
  readAccountAiApps, saveAccountAiApps, type AccountAiApps, type AccountAiAppsUpdate, type AiAppsAccess,
} from './aiAppsApi';
import { orderedAccess } from './useAiAppsSettings';
import { useVersionedForm } from './useVersionedForm';

/** Whether AI apps are on by default for one account: the installation's default, or a choice of its own. */
export type AccountSwitch = 'default' | 'on' | 'off';
/** One account's default permissions: the installation's default, or one of the three it can be. */
export type AccountMaximum = 'default' | 'read' | 'write' | 'both';
export type AccountAiAppsDraft = { enabled: AccountSwitch; maximum: AccountMaximum };
/** A set of access in the words the screen uses for it; `none` is the empty set. */
export type AccessWord = 'none' | 'read' | 'write' | 'both';

export function accessWord(scopes: readonly AiAppsAccess[]): AccessWord {
  const read = scopes.includes('tendo:read');
  const write = scopes.includes('tendo:write');
  if (read && write) return 'both';
  if (read) return 'read';
  return write ? 'write' : 'none';
}

const SCOPES: Record<Exclude<AccountMaximum, 'default'>, NonNullable<AccountAiAppsUpdate['maxScopes']>> = {
  read: ['tendo:read'],
  write: ['tendo:write'],
  both: ['tendo:read', 'tendo:write'],
};

function draftOf(policy: AccountAiApps): AccountAiAppsDraft {
  const enabled: AccountSwitch = policy.enabled === null ? 'default' : (policy.enabled ? 'on' : 'off');
  // Stored default permissions are never empty, so they are always one of the three choices.
  const word = policy.maxScopes === null ? 'default' : accessWord(orderedAccess(policy.maxScopes));
  return { enabled, maximum: word === 'none' ? 'default' : word };
}

/** The full replacement the server stores: null hands that term back to the installation default. */
function updateOf(draft: AccountAiAppsDraft): AccountAiAppsUpdate {
  return {
    enabled: draft.enabled === 'default' ? null : draft.enabled === 'on',
    maxScopes: draft.maximum === 'default' ? null : SCOPES[draft.maximum],
  };
}

/**
 * One account's AI apps: the administrator's choice for it, which the form edits and saves with the version it was
 * read at, beside the owner's own choice and what apps may do now, which only the server's answer ever changes.
 */
export function useAccountAiApps({ viewerId, userId, onSignedOut, onForbidden }: {
  viewerId: string;
  userId: string;
  onSignedOut: () => void;
  onForbidden: (duringSave: boolean) => void;
}) {
  const form = useVersionedForm<AccountAiApps, AccountAiAppsDraft>({
    scope: ['account', viewerId, 'installation', 'accountAiApps', userId],
    read: (signal) => readAccountAiApps(userId, signal),
    write: (draft, version) => saveAccountAiApps(userId, updateOf(draft), version),
    draftOf,
    // Every choice on this form is one the server accepts; a refusal of the permissions is still said on their field.
    refusedLocally: () => false,
    messages: {
      saved: 'accountAiApps.notice.saved', stale: 'accountAiApps.notice.stale',
      rejected: 'aiApps.error.rejected', failed: 'aiApps.error.save',
    },
    onSignedOut,
    onForbidden,
  });
  const { edit } = form;
  const setSwitch = useCallback((enabled: AccountSwitch) => edit((current) => ({ ...current, enabled })), [edit]);
  const setMaximum = useCallback((maximum: AccountMaximum) => edit((current) => ({ ...current, maximum })), [edit]);

  return {
    state: form.state, policy: form.value, draft: form.draft, saving: form.saving, outcome: form.outcome,
    maximumRefused: form.fieldInvalid, retry: form.retry, setSwitch, setMaximum, save: form.save,
  };
}

export type AccountAiAppsState = ReturnType<typeof useAccountAiApps>;
