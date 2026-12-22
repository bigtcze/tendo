// Adapted from shadcn/ui (MIT) — https://ui.shadcn.com
import type { InputHTMLAttributes } from 'react';
import { cn } from '../../lib/cn';

type SwitchProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'role' | 'checked' | 'onChange'> & {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  /** A save is out: the switch stays focusable (`aria-disabled`), shows as locked, and refuses a change. */
  busy?: boolean;
};

export function Switch({ checked, onCheckedChange, className, disabled, busy = false, ...props }: SwitchProps) {
  return (
    <span data-switch-root className="relative inline-flex min-h-11 w-14 items-center">
      <input
        type="checkbox"
        role="switch"
        aria-checked={checked}
        aria-disabled={busy || undefined}
        checked={checked}
        disabled={disabled}
        onChange={(event) => {
          if (busy) {
            event.currentTarget.checked = checked;
            return;
          }
          onCheckedChange(event.currentTarget.checked);
        }}
        className={cn(
          // Covers the whole visible track width and stays at least 44px tall.
          'peer absolute inset-0 z-10 m-0 h-full w-full cursor-pointer appearance-none rounded-full opacity-0',
          'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed',
          'aria-disabled:cursor-not-allowed',
          className,
        )}
        {...props}
      />
      <span
        aria-hidden="true"
        className={cn(
          'pointer-events-none relative inline-flex h-8 w-14 items-center rounded-full p-1 transition-colors',
          // The transparent input covers the track, so hover must come from the peer, not the track itself.
          // Disabled switches omit the hover variants entirely, so hovering never changes their colour.
          'bg-field peer-checked:bg-accent peer-checked:[&>span]:translate-x-6',
          !disabled && 'peer-hover:bg-muted peer-checked:peer-hover:bg-accent-strong',
          'peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-focus',
          disabled && 'opacity-60',
          // A save out on this switch dims the track the same way a disabled one is dimmed.
          'peer-aria-disabled:opacity-60',
          'motion-reduce:transition-none',
        )}
      >
        <span className="h-6 w-6 rounded-full bg-raised transition-transform motion-reduce:transition-none" />
      </span>
    </span>
  );
}
