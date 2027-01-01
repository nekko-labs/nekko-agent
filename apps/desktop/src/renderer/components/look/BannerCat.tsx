import React from 'react';

const HEAD = 'M4 5H6V7H8V9H11V10H21V9H24V7H26V5H28V19H27V22H25V24H22V26H10V24H7V22H5V19H4Z';
const EYES = {
  open: 'M11 15H13V18H11Z M20 15H22V18H20Z',
  happy: 'M9 17H10V15H11V14H12V15H13V17H12V16H10V17Z M19 17H20V15H21V14H22V15H23V17H22V16H20V17Z',
  shut: 'M10 17H14V18H10Z M19 17H23V18H19Z',
};
export type CatEyes = keyof typeof EYES;

/**
 * A large, quiet cat on a banner: `--cat` is its head, `--face` what shows
 * through. New eyes blink in. `half` lights its left side (`--cat-lit`).
 */
export function BannerCat({ eyes, half = false, className = '' }: { eyes: CatEyes; half?: boolean; className?: string }) {
  return (
    <svg className={`banner-cat ${className}`} viewBox="0 0 32 32" aria-hidden="true" shapeRendering="crispEdges" data-eyes={eyes}>
      <path className="banner-cat-head" d={HEAD} />
      {half && <path className="banner-cat-lit" d="M4 5H6V7H8V9H11V10H16V26H10V24H7V22H5V19H4Z" />}
      <path key={eyes} className="banner-cat-face banner-cat-eyes" d={EYES[eyes]} />
      <path className="banner-cat-face" d="M15 20H17V21H15Z" />
    </svg>
  );
}
