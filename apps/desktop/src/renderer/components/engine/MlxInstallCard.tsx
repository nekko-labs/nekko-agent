import { useDownloadAction } from './useDownloadAction.js';
import { EngineUpdateStatus } from './EngineUpdateStatus.js';
import { useEffect, useState } from 'react';
import type { EngineInstall, EngineInstallPreview, EngineRuntime } from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { formatBytes } from '../runtimes/verdict.js';

type CardProps = { install?: EngineInstall; onChanged: () => void };

/**
 * MLX, on an Apple Silicon Mac: Apple's own framework, usually the fastest
 * way to run a model there. Optional, and nothing is downloaded until Install.
 * Renders nothing on any other machine.
 */
export const MlxInstallCard = (props: CardProps) => <RuntimeInstallCard {...props} runtime="mlx" name="MLX"
  blurb="Apple's framework for Apple Silicon, often the fastest way to run a model on this Mac. It runs MLX models, including the ones LM Studio downloads. Optional, and installed only when you choose Install."
  previewNote="including its own Python (your system Python is not touched)" />;

/**
 * AirLLM, where it runs (an NVIDIA GPU on Windows or Linux, or Apple Silicon):
 * streams a safetensors model one layer at a time. Same flow as MLX.
 */
export const AirllmInstallCard = (props: CardProps) => <RuntimeInstallCard {...props} runtime="airllm" name="AirLLM"
  blurb="Runs Hugging Face safetensors models too big for this machine by reading one layer at a time from disk. Slow, seconds to minutes per token, so it suits background work. Optional, and installed only when you choose Install."
  previewNote="including PyTorch in its own Python (your system Python is not touched)" />;

function RuntimeInstallCard({ install, onChanged, runtime, name, blurb, previewNote }: CardProps & {
  runtime: Extract<EngineRuntime, 'mlx' | 'airllm'>; name: string; blurb: string; previewNote: string;
}) {
  const pushToast = useStore((s) => s.pushToast);
  const [preview, setPreview] = useState<EngineInstallPreview | null>(null);
  const download = useDownloadAction({ runtime });
  const [busy, setBusy] = useState(false);
  const supported = Boolean(install?.available.length);

  useEffect(() => {
    if (!supported || install?.binPath) return;
    void window.nekko.engineInstallPreview(runtime).then(setPreview).catch(() => setPreview(null));
  }, [supported, install?.binPath, runtime]);

  if (!supported) return null;

  const act = async (remove: boolean) => {
    if (busy || download.active) return;
    if (remove && !window.confirm(`Remove ${name}? Models are kept. Stop the model server first.`)) return;
    setBusy(true);
    try {
      const res = remove ? await window.nekko.engineUninstall(runtime) : await download.run(() => window.nekko.engineInstall(undefined, runtime));
      if (!res) return;
      pushToast(res.ok ? 'info' : 'error', res.message);
      onChanged();
    } catch (e) {
      pushToast('error', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-5 border-t border-line pt-4">
      <h3 className="text-sm font-semibold">{name} runtime</h3>
      <p className="mt-1 text-xs text-ink-faint">{blurb}</p>
      {install?.binPath ? (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
          <span>{install.version ?? 'Installed'} · {install.source === 'external' ? 'Your own install, never removed here' : 'Managed'}</span>
          {install.source === 'managed' && (
            <button className="btn btn-outline ml-auto py-1 text-xs" disabled={busy || download.active} onClick={() => void act(true)}>
              Uninstall {name}
            </button>
          )}
        </div>
      ) : (
        <>
          {preview && (
            <p className="mt-2 text-xs">
              {preview.version} · about {formatBytes(preview.sizeBytes)}, {previewNote}
            </p>
          )}
          <button className="btn btn-primary mt-2 py-1 text-xs" disabled={busy || download.active} onClick={() => void act(false)}>
            {download.active ? 'Downloading…' : busy ? 'Starting…' : `Install ${name}`}
          </button>
          {install?.reason && install.reason !== `${name} is not installed yet.` && (
            <p role="alert" className="mt-2 text-xs text-ink-soft">{install.reason}</p>
          )}
        </>
      )}
      <EngineUpdateStatus download={download} onChanged={onChanged} />
    </div>
  );
}
