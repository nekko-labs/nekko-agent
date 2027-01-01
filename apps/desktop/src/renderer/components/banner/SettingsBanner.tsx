import React from 'react';
import '../account/account.css';
import './banner.css';

export type BannerTone = 'plan' | 'trial' | 'alert' | 'rest' | 'free' | 'fleet' | 'disk' | 'full' | 'key';

/**
 * The top of a Settings page that is about one thing you have: what it is, how
 * it stands, and a picture of it (decision 0210). `tone` sets the ground; a
 * change of state fades from one to the next. `art` is drawn 420 by 200, at the right.
 */
export function SettingsBanner({ tone, kicker, title, line, art, children, ...rest }: {
  tone: BannerTone; kicker: React.ReactNode; title: React.ReactNode; line?: React.ReactNode; art: React.ReactNode;
  /** The foot: figures, or the one thing to do about the state. */
  children?: React.ReactNode;
} & Omit<React.HTMLAttributes<HTMLElement>, 'title'>) {
  return (
    <section className="member-card settings-banner" data-tone={tone} {...rest}>
      <svg className="banner-art" viewBox="0 0 420 200" fill="none" aria-hidden="true">{art}</svg>
      <div className="member-plan">{kicker}</div>
      <h3 className="banner-title" dir="auto">{title}</h3>
      {line && <div className="member-line">{line}</div>}
      {children && <div className="member-foot">{children}</div>}
    </section>
  );
}

export const BannerStats = ({ items }: { items: { value: React.ReactNode; label: string }[] }) => (
  <dl>{items.map((s) => <div key={s.label}><dt>{s.label}</dt><dd>{s.value}</dd></div>)}</dl>
);
