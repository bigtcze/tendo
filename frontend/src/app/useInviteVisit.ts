import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { INVITE_PATH } from './routes';

let inviteVisitFallbackCounter = 0;
export function createInviteVisitId(): string {
  const cryptoApi = globalThis.crypto;
  if (typeof cryptoApi?.randomUUID === 'function') return cryptoApi.randomUUID();
  if (typeof cryptoApi?.getRandomValues === 'function') {
    const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  }
  inviteVisitFallbackCounter += 1;
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${inviteVisitFallbackCounter.toString(36)}`;
}

/** The visit id this entry carries in its location state; only the id is ever in history, never the token. */
function visitIdOf(state: unknown): string | null {
  const visit = state && typeof state === 'object' ? (state as { inviteVisit?: unknown }).inviteVisit : undefined;
  return typeof visit === 'string' ? visit : null;
}

/** The invitation token in the fragment of the link, without the `#`; empty when there is none. */
function fragmentToken(hash: string): string {
  return hash.startsWith('#') ? hash.slice(1) : '';
}

type Visit = { id: string; token: string };
type Book = {
  /** The fragment last seen, so one fragment starts one visit however many renders show it. */
  seenFragment: string;
  /** The visit a fragment on the current entry started; it is scrubbed into that entry's state. */
  arrival: { fragment: string; visit: Visit } | null;
  /** Every visit started on this page, so Back and Forward to an entry find its token again. */
  visits: Visit[];
};

/** Starts a visit for a fragment this book has not seen yet. Pure apart from minting the id, which is kept in state. */
function noticeFragment(book: Book, token: string): Book {
  if (token === book.seenFragment) return book;
  if (!token) return { ...book, seenFragment: '' };
  const visit = { id: createInviteVisitId(), token };
  return { seenFragment: token, arrival: { fragment: token, visit }, visits: [...book.visits, visit] };
}

/**
 * The invite token is the fragment of the invitation link. It lives in memory only: the history entry carries just a
 * per-visit id, and the token is kept under that id for the life of the page, so Back and Forward to that entry restore
 * the same visit's token.
 *
 * A fragment on the page starts a visit. It is shown at once from the fragment, and an effect replaces the entry
 * without the fragment, recording the visit id in the entry's state, so the visit id does not change when it is scrubbed.
 */
export function useInviteVisit() {
  const { pathname, hash, state } = useLocation();
  const navigate = useNavigate();
  const onInvite = pathname === INVITE_PATH;
  const pendingToken = onInvite ? fragmentToken(hash) : '';
  const [book, setBook] = useState<Book>(() => noticeFragment({ seenFragment: '', arrival: null, visits: [] }, pendingToken));
  if (book.seenFragment !== pendingToken) setBook(noticeFragment(book, pendingToken));
  const arrival = book.arrival?.fragment === pendingToken ? book.arrival : null;

  useEffect(() => {
    if (!pendingToken || !arrival) return;
    navigate(INVITE_PATH, { replace: true, state: { inviteVisit: arrival.visit.id } });
  }, [arrival, navigate, pendingToken]);

  if (pendingToken) return { inviteVisit: arrival?.visit.id ?? null, inviteToken: pendingToken };
  const entryVisit = onInvite ? visitIdOf(state) : null;
  if (!entryVisit) return { inviteVisit: null, inviteToken: null };
  return { inviteVisit: entryVisit, inviteToken: book.visits.find((visit) => visit.id === entryVisit)?.token ?? null };
}
