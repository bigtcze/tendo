import { useTranslation } from 'react-i18next';
import { Button, BUSY_LOOK } from '../../components/ui/button';

/**
 * The test email: one message to the confirmed address, offered only when there is one and email is available. While it is
 * out the button is `aria-disabled`, so focus stays on it, and its label says that the test is being sent.
 */
export function EmailDestinationTest({ address, busy, sending, onTest }: {
  address: string;
  busy: boolean;
  sending: boolean;
  onTest: () => void;
}) {
  const { t } = useTranslation();
  return <div className="space-y-3">
    <Button variant="secondary" aria-disabled={busy} onClick={() => { if (!busy) onTest(); }}
      className={`w-full sm:w-auto ${BUSY_LOOK}`}>
      {sending ? t('email.test.sending') : t('email.test.send')}
    </Button>
    <p className="text-small text-muted [overflow-wrap:anywhere]">{t('email.test.hint', { address })}</p>
  </div>;
}
