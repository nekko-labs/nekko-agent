import type { HTMLAttributes, ReactNode } from 'react';
import { ChevronIcon } from '../../icons.js';

/**
 * A subsection inside a panel: a quiet row with a turning chevron and its
 * label, a faint summary beside it, and the contents indented under it. The
 * same shape as Model folders, so every fold on the Models page reads alike.
 */
export function FoldSub({ title, meta, open, children, className = '', ...rest }: {
  title: ReactNode;
  meta?: ReactNode;
  /** Open when first shown. */
  open?: boolean;
  children: ReactNode;
} & Omit<HTMLAttributes<HTMLDetailsElement>, 'title'>) {
  return (
    <details className={`fold-sub ${className}`} open={open} {...rest}>
      <summary>
        <ChevronIcon className="fold-sub-chevron" aria-hidden="true" />
        <span>{title}</span>
        {meta && <span className="fold-sub-meta">{meta}</span>}
      </summary>
      <div className="fold-sub-body">{children}</div>
    </details>
  );
}
