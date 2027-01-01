import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AccountAvatar } from './AccountAvatar';

const USER = '0198a2f0-0000-7000-8000-000000000001';
const VERSION = '0123456789abcdef0123456789abcdef';
const NEXT_VERSION = 'fedcba9876543210fedcba9876543210';

function photoOf(container: HTMLElement) {
  return container.querySelector('img');
}

function presentPhotoOf(container: HTMLElement) {
  const photo = photoOf(container);
  if (!photo) throw new Error('avatar photo missing');
  return photo;
}

describe('AccountAvatar', () => {
  it('shows the decorative photo at its versioned same-origin URL, with the initial underneath', () => {
    const { container } = render(<AccountAvatar userId={USER} login="anna" photoVersion={VERSION} />);
    const avatar = container.querySelector('[data-avatar]');
    expect(avatar).toHaveAttribute('aria-hidden', 'true');
    expect(avatar).toHaveAttribute('data-initial', 'A');
    const photo = photoOf(container);
    expect(photo).toHaveAttribute('src', `/api/v1/users/${USER}/photo?v=${VERSION}`);
    expect(photo).toHaveAttribute('alt', '');
    expect(photo).toHaveClass('absolute', 'object-cover');
  });

  it('shows only the initial when the account has no photo version', () => {
    const { container } = render(<AccountAvatar userId={USER} login="anna" />);
    expect(photoOf(container)).toBeNull();
    expect(container.querySelector('[data-avatar]')).toHaveAttribute('data-initial', 'A');
  });

  it('drops a photo that fails to load and keeps the initial', () => {
    const { container } = render(<AccountAvatar userId={USER} login="anna" photoVersion={VERSION} />);
    fireEvent.error(presentPhotoOf(container));
    expect(photoOf(container)).toBeNull();
    expect(container.querySelector('[data-avatar]')).toHaveAttribute('data-initial', 'A');
  });

  it('retries a changed photo version after a failed one, so the failure does not stick', () => {
    const { container, rerender } = render(<AccountAvatar userId={USER} login="anna" photoVersion={VERSION} />);
    fireEvent.error(presentPhotoOf(container));
    rerender(<AccountAvatar userId={USER} login="anna" photoVersion={NEXT_VERSION} />);
    expect(photoOf(container)).toHaveAttribute('src', `/api/v1/users/${USER}/photo?v=${NEXT_VERSION}`);
  });
});
