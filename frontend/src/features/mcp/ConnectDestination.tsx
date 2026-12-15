import { useTranslation } from 'react-i18next';
import { Fill } from './ConnectFrame';
import { describeRedirect, type RedirectDescription } from './connectApi';

/** One sentence per destination kind, each with the values its own catalog text names. */
function DestinationSentence({ destination }: { destination: RedirectDescription }) {
  switch (destination.kind) {
    case 'web': return <Fill id="connect.destination.web" values={{ host: destination.host }} />;
    case 'loopback': return <Fill id="connect.destination.loopback" values={{ host: destination.host }} />;
    case 'scheme': return <Fill id="connect.destination.scheme" values={{ scheme: destination.scheme }} />;
    case 'unknown': return <Fill id="connect.destination.unknown" />;
  }
}

/**
 * Where the browser will go after the decision. The host is shown exactly as the app registered it (punycode, never
 * decoded), because a lookalike host is only recognisable in that form. The private-scheme note is about Allow, so a
 * blocked request, which never offers Allow, leaves it out.
 */
export function ConnectDestination({ redirectUri, allowNote = true }: { redirectUri: string; allowNote?: boolean }) {
  const { t } = useTranslation();
  const destination = describeRedirect(redirectUri);
  return <div className="space-y-2">
    <p className="text-body text-ink [overflow-wrap:anywhere]"><DestinationSentence destination={destination} /></p>
    {destination.kind === 'scheme' && allowNote ? <p className="text-small text-muted">{t('connect.destination.schemeNote')}</p> : null}
  </div>;
}
