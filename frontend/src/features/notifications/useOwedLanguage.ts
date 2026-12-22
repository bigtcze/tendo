import { useEffect, useRef, type MutableRefObject } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * The language change the server has not yet been told about. A change made with the language switch sets `owed`; a
 * save that applies it clears it (unless the person changed language again meanwhile). `blocked` stops the owed change
 * from being sent again until the person acts (a switch, another language change, or a retry). `ended` is set once the
 * session ends or the section unmounts, and no write starts after it.
 *
 * The listener runs only for a real change made with the language switch. Opening Account never sends a language.
 */
export function useOwedLanguage(pumpRef: MutableRefObject<() => Promise<void>>) {
  const { i18n } = useTranslation();
  const owedRef = useRef(false);
  const blockedRef = useRef(false);
  // Counts language changes made with the switch; a save that started before one must not clear it.
  const changesRef = useRef(0);
  const endedRef = useRef(false);

  // Unmounting ends the section's writes too. StrictMode mounts, unmounts and mounts again, so mounting restores it.
  useEffect(() => {
    endedRef.current = false;
    return () => { endedRef.current = true; };
  }, []);

  useEffect(() => {
    const onChange = () => {
      if (endedRef.current) return;
      changesRef.current += 1;
      owedRef.current = true;
      blockedRef.current = false;
      void pumpRef.current();
    };
    i18n.on('languageChanged', onChange);
    return () => { i18n.off('languageChanged', onChange); };
  }, [i18n, pumpRef]);

  return { owedRef, blockedRef, changesRef, endedRef };
}
