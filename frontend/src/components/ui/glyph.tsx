import type { ComponentPropsWithoutRef, ReactNode } from 'react';

/**
 * Shared 24px stroke-icon frame: one stroke width and cap style across the product, hidden from assistive tech.
 * Extra SVG attributes (such as a data hook) pass through; the frame's own attributes always win.
 */
export function Glyph({ children, className = 'size-5', ...props }: { children: ReactNode; className?: string }
  & Omit<ComponentPropsWithoutRef<'svg'>, 'children' | 'className'>) {
  return (
    <svg {...props} aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" className={className}>
      {children}
    </svg>
  );
}
