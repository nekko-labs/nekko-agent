import React, { useState } from 'react';
import { providerSetupDefaults, type ProviderSetupKind } from './providerPresets.js';
import { useStore } from '../../store.js';
import { AddProvider } from './AddProvider.js';
import { ProviderChoices, SetupIllustration } from './ProviderChoices.js';
import { ImportOffer } from '../ImportChatsSection.js';
import { tx, useTexts, msg } from '../../texts.js';

export function FirstProviderSetup() {
  useTexts();
  const [kind, setKind] = useState<ProviderSetupKind>();
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const step = connected ? 3 : kind ? 2 : 1;
  const finish = async () => {
    setBusy(true);
    setError('');
    try {
      await useStore.getState().refreshProviders();
      const store = useStore.getState();
      if (store.activeSessionId) store.setView('command');
      else await store.newChat();
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  };
  return <section className="mx-auto max-w-3xl px-6 py-8">
    <div className="flex flex-col items-center text-center">
      <SetupIllustration />
      <p className="text-xs font-medium text-ink-soft">{tx('Your first agent · Step {step} of 3', { step })}</p>
      <h1 className="mt-3 text-2xl font-semibold">{connected ? tx('Your provider is connected') : kind ? tx('Connect {name}', { name: kind === 'anthropic' ? 'Claude' : tx(providerSetupDefaults(kind).label) }) : tx('Bring your first agent to life')}</h1>
      <p className="mt-2 max-w-lg text-sm text-ink-soft">{connected ? tx('Next, choose a model and give your agent its first task.') : kind ? tx('Follow the steps below. You can change your choice at any time.') : tx('Choose where your agent gets its AI. Use an account you already have, or connect models on your computer.')}</p>
      <ol className="my-6 flex gap-5 text-xs text-ink-soft" aria-label={tx('Setup progress')}>
        {[msg('Choose'), msg('Connect'), msg('Start')].map((label, index) => <li key={label} aria-current={step === index + 1 ? 'step' : undefined} style={{ color: step === index + 1 ? 'var(--accent)' : undefined }}>{index + 1}. {tx(label)}</li>)}
      </ol>
    </div>
    <div key={connected ? 'done' : kind ?? 'choose'} className="provider-step">
      {connected ? <div className="card p-6 text-center">
        <p className="mb-4 text-sm text-ink-soft">You’re in control: your conversation is only sent when you send a message.</p>
        {kind && <ImportOffer kind={kind} before={() => useStore.getState().refreshProviders()} />}
        {error && <p role="alert">{error}</p>}
        <button className="btn btn-primary" disabled={busy} onClick={finish}>{busy ? tx('Opening…') : tx('Continue to my agent')}</button>
      </div> : kind ? <>
        <button className="btn btn-ghost mb-3" onClick={() => setKind(undefined)}>{tx('← Choose a different provider')}</button>
        <AddProvider fixedKind={kind} onCancel={() => setKind(undefined)} onDone={() => setConnected(true)} />
      </> : <>
        <ProviderChoices onPick={setKind} />
        <button className="btn btn-outline mt-5 w-full" onClick={() => useStore.getState().setView('modelserver')}>{tx('Run a model with Nekko Agent instead →')}</button>
        <p className="mt-4 text-center text-xs text-ink-faint">Online providers receive the messages you send them. Local models run on your computer. Paid plans or usage charges may apply.</p>
      </>}
    </div>
  </section>;
}
