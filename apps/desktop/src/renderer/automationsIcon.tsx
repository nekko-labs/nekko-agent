import React from 'react';

/**
 * The Automations mark: work passes from one block to the next, and round again.
 * Our own drawing, on a 24px grid. This is the only place the desktop and Local
 * Web UI draw it; the phones keep one copy each
 * (apps/ios/App/Assets.xcassets/PanelIcons/nav-automations.imageset/nav-automations.svg and
 * apps/android/app/src/main/res/drawable/panel_nav_automations.xml). Change all three together.
 *
 * `icon-draw` and `icon-land` are the hover motion (styles.css): the lines draw, the last block lands.
 */
const Mark = ({ className, size, first, last }: { className?: string; size?: number; first: string; last: string }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" className={className} data-icon="automations" aria-hidden="true">
    <path className="icon-draw" pathLength={1} d="M12.5 6.4h3.2a4 4 0 0 1 4 4v1.2" stroke={first} strokeWidth="2.2" strokeLinecap="round" />
    <path className="icon-draw" pathLength={1} d="M11.5 17.6H8.3a4 4 0 0 1-4-4v-1.2" stroke={first} strokeWidth="2.2" strokeLinecap="round" />
    <rect x="2.6" y="2.6" width="8.2" height="7.6" rx="2.4" fill={first} />
    <rect className="icon-land" x="13.2" y="13.8" width="8.2" height="7.6" rx="2.4" fill={last} />
  </svg>
);

/** In its own teal and gold: the rail, tabs and menus that show colour icons. */
export const AutomationsColorIcon = ({ className }: { className?: string }) => <Mark className={className} size={22} first="#14b8a6" last="#fbbf24" />;

/** In the text's colour, beside the line icons of `icons.tsx`. */
export const AutomationsIcon = ({ className }: { className?: string }) => <Mark className={className ?? 'h-4 w-4'} first="currentColor" last="currentColor" />;
