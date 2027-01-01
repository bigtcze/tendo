import { useState } from 'react';
import { initialOf } from '../../lib/initial';

const AVATAR =
  'relative grid size-8 shrink-0 place-items-center overflow-hidden rounded-full bg-nav-selected text-sm font-semibold text-ink before:content-[attr(data-initial)]';

/**
 * A decorative account avatar: the SSO profile photo when the account has one, the login's initial otherwise. The
 * photo is a same-origin image keyed by photoVersion, so a refreshed photo is a new URL. Screen readers hear the login
 * beside it, never the avatar.
 *
 * The initial is drawn with ::before, not written as text. The photo is absolutely
 * positioned over it, so it does not shift layout.
 */
export function AccountAvatar({ userId, login, photoVersion }: { userId: string; login: string; photoVersion?: string }) {
  const src = photoVersion ? `/api/v1/users/${userId}/photo?v=${photoVersion}` : null;
  return (
    <span aria-hidden="true" data-avatar data-initial={initialOf(login)} className={AVATAR}>
      {src ? <PhotoImage key={src} src={src} /> : null}
    </span>
  );
}

/**
 * Removed after a load error. Keyed by its URL at the call site, so a changed photoVersion or user mounts a fresh image
 * with its own attempt and a failed photo never sticks to a different one.
 */
function PhotoImage({ src }: { src: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return <img src={src} alt="" decoding="async" onError={() => setFailed(true)} className="absolute inset-0 size-full object-cover" />;
}
