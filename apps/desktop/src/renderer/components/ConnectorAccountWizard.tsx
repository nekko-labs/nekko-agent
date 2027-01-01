import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ACCOUNT_PROVIDERS,
  type AccountProvider,
  type AccountProviderAvailability,
  type AccountSignInSession,
  type AccountSignInStatus,
  type ConnectorAccount,
  type ConnectorKind,
} from '@nekko-agent/shared';
import { AccountProviderIcon, ConnectorIcon } from '../connectorIcons.js';
import { CopyIcon, ExternalIcon, PlusIcon } from '../icons.js';
import { GfCloseIcon } from '../gentleface-icons.js';
import { saveDraft } from '../composerDrafts.js';
import { useStore } from '../store.js';
import { msg, tx } from '../texts.js';
import { Modal, StatusDot } from './primitives/index.js';
import { QuietTabs } from './primitives/index.js';
import { Avatar, Foot, PickRow } from './ConnectorAccountParts.js';
import { ConnectorAccountChoices } from './ConnectorAccountChoices.js';
import { KeySteps, type SetupStage, firstStage, type useConnectorSetup } from './ConnectorGrid.js';
import {
  CHOOSABLE, PRODUCT_BLURB, PROVIDER_BLURB, countWord, declinedOf, kindLabel, keyKindsOf, newProductsFor, noSignInReason,
  canSignIn, onProducts, ordinalLine, providerMeta, selectionSummary, selectedIds, servedByAccount, suggestedPrompts,
} from '../connectorAccounts.js';

type Setup = ReturnType<typeof useConnectorSetup>;

type Step = 'service' | 'about' | 'products' | 'account' | 'browser' | 'attention' | 'choose' | 'done' | 'keys';

/** Where the wizard opens. Nothing opens it at "browser" without products to ask for. */
export interface WizardStart {
  /** Opened from a service's Connect or Add account: step one is skipped. */
  provider?: AccountProvider;
  /** Add products to, or sign in again as, this account. */
  accountId?: string;
  products?: ConnectorKind[];
  /** `browser` signs in at once (Reconnect, Sign in again, Ask again); `choose` opens an account's picker. */
  at?: 'browser' | 'choose';
}

/** The bar's slots for a service: service, products (when it has several), sign-in, choose, done. */
export function stepSlots(provider: AccountProvider | undefined): ('service' | 'products' | 'signin' | 'choose' | 'done')[] {
  const several = !provider || providerMeta(provider).products.length > 1;
  return ['service', ...(several ? ['products' as const] : []), 'signin', ...(provider === 'slack' ? [] : ['choose' as const]), 'done'];
}

const SLOT_OF: Record<Step, 'service' | 'products' | 'signin' | 'choose' | 'done' | null> = {
  service: 'service', about: 'signin', products: 'products', account: 'signin', browser: 'signin', attention: 'signin',
  choose: 'choose', done: 'done', keys: null,
};

/**
 * Connect an account: sign in with the service in the browser, choose the
 * products, then what inside each, and add a second account the same way
 * (#4973, design frames 2a to 5a). Up to five steps, one decision each, and the
 * bar counts only the steps this service has. Esc closes; nothing is saved
 * until the sign-in finishes. Every sign-in step offers the key steps instead.
 */
export function ConnectorAccountWizard({
  start, accounts, providers, setup, reload, onClose,
}: {
  start?: WizardStart;
  accounts: ConnectorAccount[];
  providers: AccountProviderAvailability[] | null;
  setup: Setup;
  /** Reads the accounts again after a sign-in or a save. */
  reload: () => Promise<ConnectorAccount[]>;
  onClose: () => void;
}) {
  const [provider, setProvider] = useState<AccountProvider | undefined>(start?.provider);
  const [products, setProducts] = useState<ConnectorKind[]>(start?.products ?? []);
  const [accountId, setAccountId] = useState<string | undefined>(start?.accountId);
  /** The radio on the account step: an account id, or "new". */
  const [pick, setPick] = useState<string>(start?.accountId ?? 'new');
  const [history, setHistory] = useState<Step[]>([]);
  const [step, setStep] = useState<Step>(() => {
    if (start?.at === 'choose') return 'choose';
    if (start?.at === 'browser') return 'browser';
    if (!start?.provider) return 'service';
    return canSignIn(start.provider, providers) ? firstAfterService(start.provider) : 'keys';
  });
  const [session, setSession] = useState<AccountSignInSession | null>(null);
  const [outcome, setOutcome] = useState<{ kind: 'waiting' } | { kind: 'failed'; message?: string; cancelled?: boolean } | { kind: 'expired' }>({ kind: 'waiting' });
  const [merged, setMerged] = useState(false);
  const [current, setCurrent] = useState<ConnectorAccount[]>(accounts);
  const [copied, setCopied] = useState(false);
  const sessionRef = useRef<string | null>(null);
  const early = useRef(new Map<string, AccountSignInStatus>());
  const startedRef = useRef<number | null>(null);
  const alive = useRef(true);

  const account = current.find((a) => a.id === accountId);
  const meta = provider ? providerMeta(provider) : undefined;
  const available = provider ? canSignIn(provider, providers) : true;

  function firstAfterService(p: AccountProvider): Step {
    // Slack can also post, as the person: that is said before their browser opens.
    if (p === 'slack') return 'about';
    return providerMeta(p).products.length > 1 ? 'products' : 'browser';
  }

  const go = (next: Step) => {
    setHistory((h) => [...h, step]);
    setStep(next);
  };
  const back = () => {
    const prev = history[history.length - 1];
    if (!prev) return onClose();
    if (step === 'browser') void cancelSession();
    setHistory((h) => h.slice(0, -1));
    setStep(prev);
  };

  const cancelSession = async () => {
    const id = sessionRef.current;
    sessionRef.current = null;
    setSession(null);
    if (id) await window.nekko.cancelConnectorAccount(id).catch(() => {});
  };

  // Closing mid-sign-in abandons the session so its listener on this computer does not linger.
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (sessionRef.current) void window.nekko.cancelConnectorAccount(sessionRef.current).catch(() => {});
    };
  }, []);

  const finishSignIn = useCallback(async (status: AccountSignInStatus, asked: ConnectorKind[]) => {
    const list = await reload();
    if (!alive.current) return;
    setCurrent(list);
    const saved = list.find((a) => a.id === status.accountId);
    sessionRef.current = null;
    if (!saved) {
      setOutcome({ kind: 'failed', message: status.message ?? 'The account was not saved.' });
      return;
    }
    setAccountId(saved.id);
    setProvider(saved.provider);
    setMerged(Boolean(status.merged));
    const missing = declinedOf(saved, asked);
    const got = asked.filter((p) => saved.products[p]?.on);
    if (missing.length > 0 || got.length === 0) {
      setHistory((h) => [...h, 'browser']);
      setStep('attention');
    } else {
      afterSignIn(saved, asked);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reload]);

  /** The account is saved: go to step four if there is anything to choose, else straight to done. */
  function afterSignIn(saved: ConnectorAccount, asked: ConnectorKind[]) {
    const choosable = asked.filter((p) => saved.products[p]?.on && CHOOSABLE.has(p));
    setProducts(asked);
    setHistory([]);
    setStep(choosable.length > 0 ? 'choose' : 'done');
  }

  const handleStatus = useCallback((s: AccountSignInStatus, asked: ConnectorKind[]) => {
    if (s.state === 'success') void finishSignIn(s, asked);
    else if (s.state === 'cancelled') setOutcome({ kind: 'failed', cancelled: true });
    else if (s.state === 'error') setOutcome({ kind: 'failed', message: s.message });
  }, [finishSignIn]);

  // One subscription for the wizard's life. A status that lands before `begin` answers is kept and replayed.
  const askedRef = useRef<ConnectorKind[]>([]);
  useEffect(() => {
    return window.nekko.onConnectorAccountStatus((s) => {
      if (sessionRef.current === s.sessionId) handleStatus(s, askedRef.current);
      else early.current.set(s.sessionId, s);
    });
  }, [handleStatus]);

  // Ten minutes and the link is dead: say so and offer Try again.
  useEffect(() => {
    if (!session || outcome.kind !== 'waiting') return;
    const ms = Math.max(0, session.expiresAt - Date.now());
    const t = setTimeout(() => {
      if (sessionRef.current === session.sessionId) {
        void cancelSession();
        setOutcome({ kind: 'expired' });
      }
    }, ms);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, outcome.kind]);

  /** Starts the sign-in and opens it in the browser the way model sign-in does. */
  const signIn = useCallback(async (p: AccountProvider, ask: ConnectorKind[], withAccount?: string) => {
    setOutcome({ kind: 'waiting' });
    askedRef.current = ask;
    try {
      const s = await window.nekko.beginConnectorAccount(p, ask, withAccount ? { accountId: withAccount, loginHint: current.find((a) => a.id === withAccount)?.account } : undefined);
      if (!alive.current) { void window.nekko.cancelConnectorAccount(s.sessionId).catch(() => {}); return; }
      sessionRef.current = s.sessionId;
      setSession(s);
      const seen = early.current.get(s.sessionId);
      if (seen) handleStatus(seen, ask);
      await window.nekko.openPath(s.authUrl).catch(() => {});
    } catch (e) {
      setOutcome({ kind: 'failed', message: (e as Error).message });
    }
  }, [current, handleStatus]);

  // The browser step begins its sign-in as it opens: once per visit, and again on Try again or Ask again.
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (step !== 'browser' || !provider) return;
    if (startedRef.current === attempt) return;
    startedRef.current = attempt;
    const ask = products.length ? products : account ? onProducts(account) : providerMeta(provider).products;
    const fresh = newProductsFor(account, ask);
    void signIn(provider, fresh.length ? fresh : ask, accountId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, attempt, provider]);

  /** Goes to the browser step with a fresh sign-in. */
  const enterBrowser = (replace = false) => {
    setAttempt((n) => n + 1);
    if (replace) { setHistory([]); setStep('browser'); } else go('browser');
  };

  // ---- steps ----

  const chooseService = (p: AccountProvider) => {
    setProvider(p);
    setAccountId(undefined);
    setPick('new');
    const m = providerMeta(p);
    setProducts(m.products.length === 1 ? m.products : []);
    if (!canSignIn(p, providers)) return go('keys');
    const first = firstAfterService(p);
    if (first === 'browser') enterBrowser(); else go(first);
  };

  const afterProducts = () => {
    const own = current.filter((a) => a.provider === provider);
    if (own.length > 0 && (providerMeta(provider!).products.length > 1)) go('account');
    else { setAccountId(undefined); enterBrowser(); }
  };

  const continueFromAccount = () => {
    const chosen = pick === 'new' ? undefined : current.find((a) => a.id === pick);
    setAccountId(chosen?.id);
    if (chosen && newProductsFor(chosen, products).length === 0) {
      // Nothing new to ask for: no sign-in, straight to choosing.
      const choosable = products.filter((p) => CHOOSABLE.has(p));
      go(choosable.length ? 'choose' : 'done');
      return;
    }
    enterBrowser();
  };

  const startChat = async (text: string) => {
    await useStore.getState().newChat();
    const id = useStore.getState().activeSessionId;
    if (id) saveDraft(id, { text, images: [] });
    onClose();
  };

  const slots = stepSlots(provider);
  const slot = SLOT_OF[step];
  const at = slot ? slots.indexOf(slot) : -1;
  const title = step === 'service' ? 'Connect an account' : step === 'choose' && account ? account.account : meta?.label ?? 'Connect an account';

  const close = () => onClose();

  return (
    <Modal
      title="Connect an account"
      onClose={close}
      overlayClassName="max-[599px]:items-end"
      className="w-[440px] max-w-full max-[599px]:w-full"
    >
      <div
        className="flex max-h-[min(640px,86vh)] min-h-[420px] w-full flex-col bg-surface p-5 text-ink max-[599px]:max-h-[92vh] max-[599px]:rounded-b-none"
        style={{ borderRadius: 16, boxShadow: 'var(--shadow-float)' }}
        data-wizard-step={step}
      >
        <div className="mb-4 flex items-center gap-2">
          {meta && step !== 'service' && <AccountProviderIcon provider={meta.id} size={16} />}
          <span className="min-w-0 flex-1 truncate text-sm font-semibold">{title}</span>
          {at >= 0 && (
            <span className="flex items-center gap-1" role="img" aria-label={`Step ${at + 1} of ${slots.length}`} data-step-bar={slots.length}>
              {slots.map((s, i) => (
                <i
                  key={s}
                  className="block rounded-full"
                  style={{
                    width: 16, height: 4,
                    background: i === at ? 'var(--accent)' : i < at ? 'var(--ink-faint)' : 'var(--line)',
                    transition: 'background var(--dur-med) var(--ease-out)',
                  }}
                />
              ))}
            </span>
          )}
          <button className="btn btn-ghost px-1.5" aria-label="Close" onClick={close}><GfCloseIcon className="h-4 w-4" /></button>
        </div>

        {step === 'service' && (
          <>
            <h3 className="text-base font-semibold">What do you want to connect?</h3>
            <p className="mt-1 text-xs text-ink-faint">Sign in with the service. No keys to copy.</p>
            <div className="mt-3 min-h-0 flex-1 overflow-y-auto">
              {ACCOUNT_PROVIDERS.map((p) => {
                const n = current.filter((a) => a.provider === p.id).length;
                return (
                  <button key={p.id} type="button" className="quiet-row pointer-coarse:min-h-11" onClick={() => chooseService(p.id)}>
                    <AccountProviderIcon provider={p.id} size={20} />
                    <span className="flex min-w-0 flex-1 flex-col" style={{ gap: 'var(--q-tight)' }}>
                      <span className="truncate text-sm font-medium">{p.label}</span>
                      <span className="truncate text-xs text-ink-faint">{PROVIDER_BLURB[p.id]}</span>
                    </span>
                    {n > 0 && <span className="shrink-0 text-xs text-ink-faint">{countWord(p.id, n)}</span>}
                    <span className="text-ink-faint" aria-hidden>›</span>
                  </button>
                );
              })}
            </div>
            <Foot left={<span className="text-xs text-ink-faint">GitHub, GitLab and others are in Settings › Connectors and tools</span>} />
          </>
        )}

        {step === 'about' && meta && (
          <>
            <h3 className="text-base font-semibold">{tx('What Nekko can do in Slack')}</h3>
            <p className="mt-1 text-xs text-ink-faint">{tx('Slack asks you to allow this next.')}</p>
            <div className="mt-3 min-h-0 flex-1 overflow-y-auto" data-slack-about>
              {SLACK_ABOUT.map(([title, detail]) => (
                <div key={title} className="px-3 py-2">
                  <div className="text-sm font-medium">{tx(title)}</div>
                  <div className="mt-1 text-xs text-ink-soft">{tx(detail)}</div>
                </div>
              ))}
            </div>
            <Foot
              left={<button className="btn btn-ghost" onClick={back}>{tx('Back')}</button>}
              right={<button className="btn btn-primary" onClick={() => enterBrowser()}><ExternalIcon className="h-3.5 w-3.5" />{tx('Sign in with Slack')}</button>}
            />
            <KeyLink text={tx('Post as an app with a bot token instead')} onClick={() => go('keys')} />
          </>
        )}

        {step === 'products' && meta && (
          <>
            <h3 className="text-base font-semibold">Choose what to connect</h3>
            <p className="mt-1 text-xs text-ink-faint">{meta.id === 'microsoft' ? 'Work, school or personal Microsoft accounts. Read only.' : 'Read only. Nekko never sends, edits or deletes.'}</p>
            <div className="mt-3 min-h-0 flex-1 overflow-y-auto">
              {meta.products.map((k) => (
                <PickRow
                  key={k} type="checkbox" checked={products.includes(k)}
                  onChange={(on) => setProducts((cur) => (on ? meta.products.filter((p) => p === k || cur.includes(p)) : cur.filter((p) => p !== k)))}
                  leading={<ConnectorIcon kind={k} size={20} />} title={kindLabel(k)} detail={PRODUCT_BLURB[k]}
                />
              ))}
            </div>
            <Foot
              left={<button className="btn btn-ghost" onClick={back}>Back</button>}
              right={<button className="btn btn-primary" disabled={products.length === 0} onClick={afterProducts}>Continue</button>}
            />
            <KeyLink onClick={() => go('keys')} />
          </>
        )}

        {step === 'account' && meta && (
          <>
            <h3 className="text-base font-semibold">Which {meta.label} account?</h3>
            <p className="mt-1 text-xs text-ink-faint">Add {products.map(kindLabel).join(' and ')} to one you have, or sign in to another.</p>
            <div className="mt-3 min-h-0 flex-1 overflow-y-auto">
              {current.filter((a) => a.provider === meta.id).map((a) => {
                const has = onProducts(a);
                const adds = newProductsFor(a, products);
                return (
                  <PickRow
                    key={a.id} type="radio" name="wizard-account" checked={pick === a.id} onChange={() => setPick(a.id)}
                    leading={<Avatar account={a} />} title={a.account}
                    detail={adds.length === 0 ? `Already has ${has.map(kindLabel).join(', ')}` : `${has.length ? `Has ${has.map(kindLabel).join(', ')}. ` : ''}Adds ${adds.map(kindLabel).join(', ')}`}
                  />
                );
              })}
              <PickRow
                type="radio" name="wizard-account" checked={pick === 'new'} onChange={() => setPick('new')}
                leading={<PlusIcon className="h-4 w-4 text-accent" />} title={`Another ${meta.label} account`} detail={`Choose it on ${meta.label}'s page`}
              />
            </div>
            <Foot
              left={<button className="btn btn-ghost" onClick={back}>Back</button>}
              right={<button className="btn btn-primary" onClick={continueFromAccount}><ExternalIcon className="h-3.5 w-3.5" />Sign in with {meta.label}</button>}
            />
            <KeyLink onClick={() => go('keys')} />
          </>
        )}

        {step === 'browser' && meta && (
          <BrowserWait
            label={meta.label} provider={meta.id} outcome={outcome} session={session} copied={copied}
            onCancel={() => { void cancelSession(); back(); }}
            onCopy={() => { if (session) { void navigator.clipboard?.writeText(session.authUrl); setCopied(true); setTimeout(() => setCopied(false), 1600); } }}
            onOpen={() => { if (session) void window.nekko.openPath(session.authUrl).catch(() => {}); }}
            onTryAgain={() => { void cancelSession(); enterBrowser(true); }}
            onClose={close}
            onKey={() => { void cancelSession(); go('keys'); }}
          />
        )}

        {step === 'attention' && meta && account && (
          <>
            <div className="flex-1 overflow-y-auto">
              {askedList(products, account).map((k) => {
                const declined = account.products[k]?.missing === 'declined';
                return (
                  <div key={k} className="quiet-row" data-product={k}>
                    <ConnectorIcon kind={k} size={20} />
                    <span className="flex min-w-0 flex-1 flex-col" style={{ gap: 'var(--q-tight)' }}>
                      <span className="truncate text-sm font-medium">{kindLabel(k)}</span>
                      {declined && <span className="truncate text-xs text-ink-faint">Access wasn't allowed on {meta.label}'s page</span>}
                    </span>
                    {declined ? (
                      <button className="btn" onClick={() => { setProducts([k]); enterBrowser(true); }}>Ask again</button>
                    ) : (
                      <span className="flex items-center gap-1 text-xs text-ink-soft"><StatusDot tone="success" size={6} />Connected</span>
                    )}
                  </div>
                );
              })}
            </div>
            <Foot
              left={<button className="btn btn-ghost" onClick={close}>Close</button>}
              right={(() => {
                const got = askedList(products, account).filter((k) => account.products[k]?.on);
                return <button className="btn btn-primary" disabled={got.length === 0} onClick={() => afterSignIn(account, got)}>
                  {got.length ? `Continue with ${got.map(kindLabel).join(' and ')}` : 'Continue'}
                </button>;
              })()}
            />
          </>
        )}

        {step === 'choose' && account && (
          <ConnectorAccountChoices
            account={account}
            products={(products.length ? products : onProducts(account)).filter((p) => CHOOSABLE.has(p) && account.products[p]?.on)}
            setup={setup}
            onBack={start?.at === 'choose' ? close : undefined}
            onFinish={(list) => {
              void (async () => {
                void list;
                const next = await reload();
                if (!alive.current) return;
                setCurrent(next);
                if (start?.at === 'choose') return close();
                setHistory([]);
                setStep('done');
              })();
            }}
          />
        )}

        {step === 'done' && account && (
          <>
            <div className="min-h-0 flex-1 overflow-y-auto">
              <div className="flex flex-col items-center px-2 pb-4 pt-2 text-center">
                <Avatar account={account} size={44} />
                <div className="mt-3 text-base font-semibold">{account.account} is connected</div>
                <div className="mt-1 text-xs text-ink-faint">
                  {merged ? 'Signed in to an account you already had; its products were added.' : ordinalLine(account, current)}
                </div>
              </div>
              {(products.length ? products : onProducts(account)).filter((k) => account.products[k]?.on).map((k) => (
                <div key={k} className="quiet-row" data-product={k}>
                  <ConnectorIcon kind={k} size={20} />
                  <span className="flex min-w-0 flex-1 flex-col" style={{ gap: 'var(--q-tight)' }}>
                    <span className="truncate text-sm font-medium">{kindLabel(k)}</span>
                    <span className="truncate text-xs text-ink-faint">{k === 'slack' ? tx('Reads what you can see. Posts as you') : CHOOSABLE.has(k) ? selectionSummary(k, selectedIds(account, k)) : 'Everything'}</span>
                  </span>
                  <span className="flex items-center gap-1 text-xs text-ink-soft"><StatusDot tone="success" size={6} />Connected</span>
                </div>
              ))}
              {suggestedPrompts(onProducts(account).filter((k) => products.includes(k) || products.length === 0)).length > 0 && (
                <div style={{ marginTop: 'var(--q-group)' }}>
                  <div className="quiet-group-label px-3 text-xs font-medium text-ink-soft">Try it</div>
                  <div className="mt-2 flex flex-wrap gap-2 px-3">
                    {suggestedPrompts(onProducts(account).filter((k) => products.includes(k) || products.length === 0)).map((text) => (
                      <button key={text} className="btn" onClick={() => void startChat(text)}>{text}</button>
                    ))}
                  </div>
                </div>
              )}
            </div>
            <Foot
              left={<button className="btn btn-ghost" onClick={() => { setProvider(undefined); setAccountId(undefined); setProducts([]); setHistory([]); setStep('service'); }}>Connect another</button>}
              right={<button className="btn btn-primary" onClick={close}>Done</button>}
            />
          </>
        )}

        {step === 'keys' && meta && (
          <KeyStage
            provider={meta.id} available={available} reason={noSignInReason(meta.id, providers)} setup={setup}
            onBack={history.length ? back : undefined} onClose={close}
          />
        )}
      </div>
    </Modal>
  );
}

/** What a Slack sign-in allows, said before the browser opens (#6123). */
const SLACK_ABOUT: [string, string][] = [
  [msg('Read'), msg('The channels you can see, and search in everything you can search, direct messages included.')],
  [msg('Post as you'), msg("Only when a step in your automation says so. The message has your name on it, not Nekko's.")],
  [msg('No ping for you'), msg('Slack does not notify you about your own messages. To be pinged, use a bot token.')],
];

/** The products the sign-in asked for, in the service's order. */
function askedList(products: ConnectorKind[], account: ConnectorAccount): ConnectorKind[] {
  const all = providerMeta(account.provider).products;
  return all.filter((k) => products.includes(k));
}

/** "Use a key instead", under a sign-in step. */
function KeyLink({ onClick, text = 'Use a key instead' }: { onClick: () => void; text?: string }) {
  return (
    <button type="button" className="mt-3 self-center text-xs text-ink-soft hover:text-ink hover:underline" onClick={onClick}>
      {text}
    </button>
  );
}

/** Step three's waiting room (frame 2d) and its ways out (4b). */
function BrowserWait({
  label, provider, outcome, session, copied, onCancel, onCopy, onOpen, onTryAgain, onClose, onKey,
}: {
  label: string;
  provider: AccountProvider;
  outcome: { kind: 'waiting' } | { kind: 'failed'; message?: string; cancelled?: boolean } | { kind: 'expired' };
  session: AccountSignInSession | null;
  copied: boolean;
  onCancel: () => void;
  onCopy: () => void;
  onOpen: () => void;
  onTryAgain: () => void;
  onClose: () => void;
  onKey: () => void;
}) {
  const waiting = outcome.kind === 'waiting';
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center text-center">
        <div className="flex items-center gap-3" aria-hidden>
          <span className="text-ink"><NekkoMark /></span>
          <span className={`block h-0 w-10 border-t-2 border-dashed ${waiting ? 'animate-pulse' : ''}`} style={{ borderColor: 'var(--line)' }} />
          <AccountProviderIcon provider={provider} size={32} />
        </div>
        {waiting && (
          <>
            <div className="mt-5 text-base font-semibold">Finish signing in in your browser</div>
            <div className="mt-1 text-xs text-ink-faint">{label} opened in your browser. Come back here when it says done.</div>
            <div className="mt-5 flex items-center gap-2 text-sm text-ink-soft" role="status">
              <span className="spinner h-3.5 w-3.5" aria-hidden />
              {session ? `Waiting for ${label}` : 'Opening your browser'}
            </div>
          </>
        )}
        {outcome.kind === 'failed' && (
          <>
            <div className="mt-5 text-base font-semibold">{outcome.cancelled ? 'Sign-in was cancelled' : "Sign-in didn't finish"}</div>
            <div className="mt-1 text-xs text-ink-faint" role={outcome.cancelled ? undefined : 'alert'}>
              {outcome.cancelled ? 'Nothing was saved.' : outcome.message || 'Nothing was saved.'}
            </div>
          </>
        )}
        {outcome.kind === 'expired' && (
          <>
            <div className="mt-5 text-base font-semibold">The sign-in link expired</div>
            <div className="mt-1 text-xs text-ink-faint">It lasts 10 minutes. Nothing was saved.</div>
          </>
        )}
      </div>
      {waiting ? (
        <Foot
          left={<button className="btn btn-ghost" onClick={onCancel}>Cancel</button>}
          right={(
            <>
              <button className="btn btn-ghost" disabled={!session} onClick={onCopy}><CopyIcon className="h-3.5 w-3.5" />{copied ? 'Copied' : 'Copy link'}</button>
              <button className="btn" disabled={!session} onClick={onOpen}><ExternalIcon className="h-3.5 w-3.5" />Open again</button>
            </>
          )}
        />
      ) : (
        <Foot
          left={<button className="btn btn-ghost" onClick={onClose}>Close</button>}
          right={<button className="btn btn-primary" onClick={onTryAgain}>Try again</button>}
        />
      )}
      <KeyLink onClick={onKey} />
    </>
  );
}

/** Nekko's own mark, in the ink. */
function NekkoMark() {
  return (
    <svg width="32" height="26" viewBox="0 0 56 46" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden>
      <path d="M8 37V9l12 10h16L48 9v28m-34 0v7h9v-7m10 0v7h9v-7" />
      <path d="m19 29 3-3 3 3m6 0 3-3 3 3m-12 3q3 5 6 0" />
    </svg>
  );
}

/** The existing key steps for a service, in place (frame 4c) or behind "Use a key instead". */
function KeyStage({
  provider, available, reason, setup, onBack, onClose,
}: {
  provider: AccountProvider;
  available: boolean;
  reason: string;
  setup: Setup;
  onBack?: () => void;
  onClose: () => void;
}) {
  const kinds = keyKindsOf(provider);
  const [kind, setKind] = useState<ConnectorKind>(kinds[0]!);
  const rp = setup.rowProps(kind);
  const stage: SetupStage = rp.stage === 'closed' ? firstStage(kind) : rp.stage;
  const label = kindLabel(kind);
  const keyed = rp.connected && !servedByAccount(rp.config);
  return (
    <>
      <h3 className="text-base font-semibold">{kinds.length > 1 ? 'Use a key' : `Use ${keyNoun(kind)}`}</h3>
      <p className="mt-1 text-xs text-ink-faint">{available ? (provider === 'slack' ? tx('Messages come from your Slack app, not from you, and Slack notifies you about them.') : `Connect ${providerMeta(provider).label} with a key instead of signing in.`) : reason}</p>
      {kinds.length > 1 && (
        <QuietTabs
          className="mt-3" label="Connector" value={kind} onChange={setKind}
          items={kinds.map((k) => ({ value: k, label: kindLabel(k), icon: <ConnectorIcon kind={k} size={14} /> }))}
        />
      )}
      <div className="mt-3 min-h-0 flex-1 overflow-y-auto" data-key-steps={kind}>
        {keyed ? (
          <p className="flex items-center gap-2 px-3 py-2 text-sm"><StatusDot tone="success" size={6} />{label} is connected with a key.</p>
        ) : (
          <KeySteps
            kind={kind} label={label} stage={stage} token={rp.token} fields={rp.fields} busy={rp.busy} indent={0}
            onStage={rp.onStage} onToken={rp.onToken} onField={rp.onField} onConnect={rp.onConnect}
          />
        )}
        {rp.error && <p className="px-3 pb-2 text-xs" style={{ color: 'var(--danger-text)' }} role="alert">{rp.error}</p>}
      </div>
      <Foot
        left={onBack ? <button className="btn btn-ghost" onClick={onBack}>Back</button> : <button className="btn btn-ghost" onClick={onClose}>Close</button>}
        right={keyed ? <button className="btn btn-primary" onClick={onClose}>Done</button> : undefined}
      />
    </>
  );
}

/** "a bot token", "an API key": what the key step is called. */
function keyNoun(kind: ConnectorKind): string {
  switch (kind) {
    case 'discord': case 'slack': return 'a bot token';
    case 'teams': return 'a webhook or token';
    case 'jira': return 'an API token';
    case 'trello': return 'a key and token';
    default: return 'an API key';
  }
}
