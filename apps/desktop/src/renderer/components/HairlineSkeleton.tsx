import type { CSSProperties } from 'react';

/**
 * A loading placeholder drawn as a 1px outline in the shape of what is loading.
 * It types in left to right (a photo draws top to bottom), lights up in the
 * theme accent as it starts, settles to the hairline, holds, then clears and
 * goes again. `index` staggers the pieces of one skeleton so they type in
 * reading order. Pure CSS (styles.css): reduced motion and an inactive app show
 * the still outline.
 *
 * Takes its size from its container: size it with Tailwind classes or a style.
 */
export function HairlineSkeleton({ className, style, label, index = 0, image = false }: {
  className?: string;
  style?: CSSProperties;
  label?: string;
  index?: number;
  /** A photo or other picture: an inset frame that draws downward. */
  image?: boolean;
}) {
  return (
    // Without a label it is one piece of a larger skeleton that announces itself once (Skeleton.tsx).
    <span
      className={`hairline-skeleton${image ? ' hairline-skeleton-image' : ''} ${className ?? ''}`}
      style={{ ...style, '--i': index } as CSSProperties}
      role={label ? 'status' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    />
  );
}
