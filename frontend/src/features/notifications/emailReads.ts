import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { SignedOutError } from '../../lib/queryClient';
import type { EmailData } from './emailModel';
import { readEmailSettings } from './notificationsApi';

/**
 * Reads the settings again into the query cache. Null when the read failed; a refused session reports through
 * `onSignedOut` and nothing else changes.
 */
export async function rereadInto(queryClient: QueryClient, key: QueryKey, onSignedOut: () => void): Promise<EmailData | null> {
  try {
    return await queryClient.fetchQuery({ queryKey: key, queryFn: ({ signal }) => readData(signal), staleTime: 0 });
  } catch (failure) {
    if (failure instanceof SignedOutError) onSignedOut();
    return null;
  }
}

/** One read of the settings. A signed-out answer and any other failure are thrown, so the query can tell them apart. */
export async function readData(signal?: AbortSignal): Promise<EmailData> {
  const result = await readEmailSettings(signal);
  if (result.kind === 'ok') return { settings: result.settings, version: result.version };
  if (result.kind === 'unauthenticated') throw new SignedOutError();
  throw new Error(`email settings ${result.kind}`);
}
