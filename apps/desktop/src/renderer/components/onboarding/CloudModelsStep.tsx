import React, { useEffect } from 'react';
import type { ProviderConfig, Recommendations } from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { ProviderMark } from '../providers/ProviderMark.js';
import { CLOUD_GROUPS, cloudOption, hasAnyModel, isModestMachine, setupLabel, useModelsSetup, type Chosen } from './modelsSetup.js';
import { PickRow } from './modelsStepParts.js';
import { useChosen } from './useChosen.js';
import { useModelsData } from './useModelsData.js';

type CommitRef = React.MutableRefObject<(() => Promise<void | boolean>) | null>;

export const CLOUD_LEAD = 'Optional. For bigger jobs, on a plan you pay for or an API key.';
export const CLOUD_LEAD_MODEST = 'Recommended on this computer: cloud models take the big jobs your laptop can’t.';
export const CLOUD_NEED = 'Pick a model here, or go back and pick one on this computer.';

export interface CloudPaneProps {
  ticked: string[];
  /** Ids of providers already connected. */
  connected: string[];
  onToggle: (id: string) => void;
  modest: boolean;
  /** Nothing is picked anywhere: this step is no longer optional. */
  needed: boolean;
}

/** Every provider the Models page offers, grouped by how it is paid for. */
export function CloudModelsPane(p: CloudPaneProps) {
  return (
    <div className="w-full" data-models-step="cloud">
      <h1 className="text-center text-2xl font-semibold tracking-tight">Want cloud models too?</h1>
      <p className="mx-auto mt-2 max-w-md text-center text-sm leading-relaxed text-ink-soft" data-models-lead>{p.modest ? CLOUD_LEAD_MODEST : CLOUD_LEAD}</p>
      {CLOUD_GROUPS.map((g) => (
        <section key={g.label} className="mt-6" aria-label={g.label}>
          <h2 className="mb-2 text-sm font-semibold">{g.label}</h2>
          <div className="grid gap-x-5 sm:grid-cols-2">
            {g.ids.map((id) => {
              const o = cloudOption(id);
              const connected = p.connected.includes(id);
              return (
                <PickRow
                  key={id}
                  on={connected || p.ticked.includes(id)}
                  disabled={connected}
                  mark={<ProviderMark kind={id} tile label={o.name} />}
                  title={o.name}
                  detail={connected ? 'Connected' : o.sub}
                  onToggle={() => p.onToggle(id)}
                  data-cloud={id}
                />
              );
            })}
          </div>
        </section>
      ))}
      {p.needed && <p className="mt-6 text-sm text-ink-soft" role="status" data-cloud-needed>{CLOUD_NEED}</p>}
    </div>
  );
}

/**
 * Cloud models: optional unless nothing was picked on this computer. The flow's
 * primary button reads `modelsNextLabel()` ("Set up 4 models") and calls
 * `commitRef`, which answers false (staying here) while nothing is picked
 * anywhere. This step connects nothing: the next one signs in to each.
 */
export function CloudModelsStep({ commitRef }: { commitRef: CommitRef; onSubmit?: () => void }) {
  const s = useModelsSetup();
  const providers: ProviderConfig[] = useStore((st) => st.providers);
  const c = useChosen();
  const data = useModelsData();
  const any = c ? hasAnyModel(c) : true;

  useEffect(() => {
    commitRef.current = async () => {
      if (c && !hasAnyModel(c)) return false;
      return true;
    };
    return () => { commitRef.current = null; };
  }, [commitRef, c]);

  const recs = data.recs && data.recs !== 'failed' ? (data.recs as Recommendations) : null;
  return (
    <CloudModelsPane
      ticked={s.cloud}
      connected={providers.length ? CLOUD_GROUPS.flatMap((g) => g.ids).filter((id) => providers.some(cloudOption(id).matches)) : []}
      onToggle={s.toggleCloud}
      modest={isModestMachine(recs)}
      needed={!any}
    />
  );
}

/** The flow's primary button on the cloud step: what will be set up, or why not. */
export function modelsNextLabel(c: Chosen | null): string {
  return c ? setupLabel(c) : 'Continue';
}

/** The same, read from the store, for a flow that renders the button itself. */
export function useModelsNextLabel(): string {
  return modelsNextLabel(useChosen());
}
