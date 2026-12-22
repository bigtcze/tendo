import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { EmailNotice, NoticeSetter } from './emailModel';
import { confirmCode, sendCode, sendTest, type AddressContext, type FieldError, type SendOrigin } from './addressFlows';
import type { EmailSettingsState } from './useEmailSettings';
import type { WriteAction, WriteGate } from './useWriteGate';

export type { FieldError, SendOrigin };

/**
 * The address steps: a code goes to a new address, the person types it back, and the confirmed address becomes the
 * destination. Every request holds the section's write gate until its answer is settled, including any re-read the answer
 * needs; only then does an owed language change go out. The typed address and code live only in this state.
 */
export function useEmailAddress({ settings, gate, setNotice }: {
  settings: EmailSettingsState;
  gate: WriteGate;
  setNotice: NoticeSetter;
}) {
  const { i18n } = useTranslation();
  const [address, setAddressValue] = useState('');
  const [code, setCodeValue] = useState('');
  const [editing, setEditing] = useState(false);
  const [fieldError, setFieldError] = useState<FieldError | null>(null);
  // Each deliberate move of focus bumps its counter; the step that owns the target reacts to a change only.
  const [codeFocus, setCodeFocus] = useState(0);
  const [destinationFocus, setDestinationFocus] = useState(0);
  const [addressFocus, setAddressFocus] = useState(0);
  const enterAddressStep = (prefill?: string) => {
    if (prefill !== undefined) setAddressValue(prefill);
    setEditing(true);
    setAddressFocus((serial) => serial + 1);
  };

  const ctx: AddressContext = {
    settings,
    language: i18n.language,
    run: async (action: WriteAction, call, settle) => {
      if (!gate.begin(action)) return;
      try {
        await settle(await call());
      } finally {
        gate.end();
      }
      await settings.pump();
    },
    onSignedOut: settings.endSession,
    setNotice: (next: EmailNotice | null) => setNotice(next),
    setFieldError,
    setCode: setCodeValue,
    setAddress: setAddressValue,
    enterAddressStep,
    leaveAddressStep: () => setEditing(false),
    focusCode: () => setCodeFocus((serial) => serial + 1),
    focusDestination: () => setDestinationFocus((serial) => serial + 1),
  };

  return {
    address,
    code,
    editing,
    fieldError,
    busy: gate.busy,
    busyAction: gate.action,
    codeFocus,
    destinationFocus,
    addressFocus,
    setAddress: (value: string) => { setAddressValue(value); setFieldError(null); },
    setCode: (value: string) => { setCodeValue(value); setFieldError(null); },
    startChange: (prefill?: string) => {
      setFieldError(null);
      setNotice(null);
      enterAddressStep(prefill);
    },
    /** Back out of the address step to the screen as it was; focus goes to the destination heading. */
    cancelChange: () => {
      setFieldError(null);
      setNotice(null);
      setEditing(false);
      ctx.focusDestination();
    },
    send: (target: string, origin: SendOrigin) => sendCode(ctx, target, origin),
    confirm: () => confirmCode(ctx, code),
    test: () => sendTest(ctx),
  };
}

export type EmailAddressState = ReturnType<typeof useEmailAddress>;
