import { useMemo, useRef } from 'react';
import type { Translate } from '../../i18n';
import { useScopedReads } from '../../app/useScopedReads';
import { useItemDetail, type DetailReads } from './useItemDetail';
import { useItemDetailActions } from './useItemDetailActions';
import { useItemDetailCompletion } from './useItemDetailCompletion';
import { useItemDetailBusy } from './useItemDetailBusy';
import { useItemDetailEdit } from './useItemDetailEdit';
import { useItemDetailHistory } from './useItemDetailHistory';
import type { LoadGeneration } from './useLoadGeneration';

type Options = {
  householdId: string;
  itemId: string;
  userId: string;
  onSignedOut: () => void;
  t: Translate;
  loads: LoadGeneration;
};

/** Every read part the detail screen makes; discarding the screen's reads cancels each of them. */
const DETAIL_PARTS = ['item', 'subject', 'members', 'history', 'choices'];

export function useItemDetailScreenState({ householdId, itemId, userId, onSignedOut, t, loads }: Options) {
  const { read, cancel } = useScopedReads(['account', userId, 'household', householdId, 'items', 'detail', itemId]);
  const reads: DetailReads = useMemo(() => ({
    read,
    cancel,
    discard: () => { for (const part of DETAIL_PARTS) void cancel(part); },
  }), [read, cancel]);
  const historySectionRef = useRef<HTMLElement>(null);
  const historyHeadingRef = useRef<HTMLHeadingElement>(null);
  const history = useItemDetailHistory({
    headingRef: historyHeadingRef,
    sectionRef: historySectionRef,
    householdId,
    itemId,
    onSignedOut,
    reads,
  });
  const detail = useItemDetail({ householdId, itemId, onSignedOut, loads, history, reads });
  const busy = useItemDetailBusy();
  const returnEditFocusRef = useRef(false);
  const moreActionsRef = useRef<HTMLButtonElement>(null);
  const noticeRef = useRef<HTMLParagraphElement>(null);
  const completionNoticeRef = useRef<HTMLDivElement>(null);
  const edit = useItemDetailEdit({ householdId, itemId, onSignedOut, t, detail, busy, loads, reads, returnEditFocusRef });
  const actions = useItemDetailActions({ householdId, itemId, onSignedOut, detail, busy, loads });
  const completion = useItemDetailCompletion({ userId, householdId, itemId, onSignedOut, detail, busy, loads, reads, noticeRef: completionNoticeRef, history });
  const focusRefs = { returnEditFocusRef, moreActionsRef, noticeRef, completionNoticeRef };
  const focus = { busy, actions: completion, refs: focusRefs, detail, focusAfterMutationRef: detail.focusAfterMutationRef };

  return {
    historySectionRef,
    historyHeadingRef,
    history,
    detail,
    busy,
    returnEditFocusRef,
    moreActionsRef,
    noticeRef,
    completionNoticeRef,
    edit,
    completion,
    actions: { ...actions, ...completion },
    focusRefs,
    focus,
  };
}
