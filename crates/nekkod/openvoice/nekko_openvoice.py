"""Nekko Agent's driver for the OpenVoice V2 tone-colour converter (MIT).

Run as `python -I nekko_openvoice.py <pack-root> <command> ...` by the daemon;
it prints one JSON object per line on stdout (`progress`, then `done`, or
`error`) and nothing else. Commands:

  embed   <in.wav> <out.se>               speaker embedding of a reference clip
  convert <in.wav> <target.se> <out.wav>  change the voice in a recording
  check                                   load the model and the VAD once (after install)

Input WAVs are mono 22050 Hz 16-bit (the daemon makes them with ffmpeg).
Only the converter path of OpenVoice is used: no watermark, no Whisper, no
wavmark. Speech is found with Silero VAD (MIT), whose TorchScript model ships
in the silero-vad wheel.
"""

import ctypes
import json
import os
import sys
import warnings
import wave

warnings.filterwarnings("ignore")

RATE = 22050
VAD_RATE = 16000
CHUNK_SECONDS = 20.0
MIN_SPEECH_SECONDS = 3.0
TAU = 0.3


def say(**event):
    sys.stdout.write(json.dumps(event) + "\n")
    sys.stdout.flush()


def fail(message):
    say(event="error", message=message)
    sys.exit(1)


def setup(root):
    sys.path.insert(0, os.path.join(root, "site"))
    sys.path.insert(0, os.path.join(root, "code"))
    global torch
    import torch  # noqa: F401


def read_wav(path):
    with wave.open(path, "rb") as w:
        if w.getnchannels() != 1 or w.getsampwidth() != 2 or w.getframerate() != RATE:
            fail("The recording was not decoded to 22050 Hz mono.")
        raw = w.readframes(w.getnframes())
    samples = torch.frombuffer(bytearray(raw), dtype=torch.int16).to(torch.float32) / 32768.0
    return samples


def write_wav(path, samples):
    pcm = (samples.clamp(-1.0, 1.0) * 32767.0).round().to(torch.int16)
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(ctypes.string_at(pcm.contiguous().data_ptr(), pcm.numel() * 2))


def choose_device():
    wanted = os.environ.get("NEKKO_OPENVOICE_DEVICE", "").strip()
    if wanted:
        return wanted
    if torch.backends.mps.is_available():
        return "mps"
    return "cpu"


class Converter:
    def __init__(self, root, device):
        from openvoice import utils
        from openvoice.models import SynthesizerTrn

        self.device = device
        weights = os.path.join(root, "weights")
        self.hps = utils.get_hparams_from_file(os.path.join(weights, "config.json"))
        model = SynthesizerTrn(
            len(getattr(self.hps, "symbols", [])),
            self.hps.data.filter_length // 2 + 1,
            n_speakers=self.hps.data.n_speakers,
            **self.hps.model,
        )
        ckpt = torch.load(os.path.join(weights, "checkpoint.pth"), map_location="cpu", weights_only=True)
        model.load_state_dict(ckpt["model"], strict=False)
        model.eval()
        self.model = model.to(device)

    def spec(self, samples):
        from openvoice.mel_processing import spectrogram_torch

        d = self.hps.data
        y = samples.to(self.device).unsqueeze(0)
        return spectrogram_torch(y, d.filter_length, d.sampling_rate, d.hop_length, d.win_length, center=False)

    def embedding(self, samples):
        with torch.no_grad():
            g = self.model.ref_enc(self.spec(samples).transpose(1, 2)).unsqueeze(-1)
        return g.detach().cpu()

    def convert(self, samples, src_se, tgt_se):
        with torch.no_grad():
            spec = self.spec(samples)
            lengths = torch.LongTensor([spec.size(-1)]).to(self.device)
            out = self.model.voice_conversion(
                spec, lengths, sid_src=src_se.to(self.device), sid_tgt=tgt_se.to(self.device), tau=TAU
            )[0][0, 0]
        return out.detach().cpu().float()


def speech_spans(root, samples):
    """(start, end) sample spans of speech in 22050 Hz `samples`, by Silero VAD."""
    import torch.nn.functional as F

    path = os.path.join(root, "site", "silero_vad", "data", "silero_vad.jit")
    vad = torch.jit.load(path, map_location="cpu")
    vad.eval()
    n16 = int(samples.numel() * VAD_RATE / RATE)
    x = F.interpolate(samples.view(1, 1, -1), size=n16, mode="linear", align_corners=False).view(-1)
    window = 512
    vad.reset_states()
    flags = []
    with torch.no_grad():
        for i in range(0, n16 - window + 1, window):
            flags.append(float(vad(x[i : i + window].unsqueeze(0), VAD_RATE).item()) >= 0.5)
    step = RATE * window / VAD_RATE
    spans = []
    start = None
    quiet = 0
    max_quiet = int(0.35 * VAD_RATE / window)
    for i, f in enumerate(flags):
        if f:
            if start is None:
                start = i
            quiet = 0
        elif start is not None:
            quiet += 1
            if quiet > max_quiet:
                spans.append((start, i - quiet + 1))
                start, quiet = None, 0
    if start is not None:
        spans.append((start, len(flags) - quiet))
    pad = int(0.1 * RATE)
    out = []
    for a, b in spans:
        if (b - a) * window / VAD_RATE < 0.4:
            continue
        out.append((max(0, int(a * step) - pad), min(samples.numel(), int(b * step) + pad)))
    return out


def reference_pieces(root, samples, limit_seconds):
    """Speech from `samples` cut into pieces of at most 10 s, up to `limit_seconds` of speech."""
    pieces, total = [], 0.0
    for a, b in speech_spans(root, samples):
        for s in range(a, b, 10 * RATE):
            piece = samples[s : min(b, s + 10 * RATE)]
            if piece.numel() >= int(1.0 * RATE):
                pieces.append(piece)
                total += piece.numel() / RATE
        if total >= limit_seconds:
            break
    return pieces, total


def embed_of(root, conv, samples, limit_seconds):
    pieces, total = reference_pieces(root, samples, limit_seconds)
    if total < MIN_SPEECH_SECONDS:
        fail(
            "There is too little speech in that recording to learn a voice from "
            f"({total:.1f} s found, at least {MIN_SPEECH_SECONDS:.0f} s needed). "
            "Use a clearer clip of one person speaking."
        )
    ses = torch.stack([conv.embedding(p) for p in pieces])
    return ses.mean(0), total


def quiet_cut(samples, near, reach):
    """The quietest 20 ms position within `reach` samples of `near`."""
    lo, hi = max(0, near - reach), min(samples.numel(), near + reach)
    frame = int(0.02 * RATE)
    best, best_e = near, None
    for p in range(lo, hi - frame, frame):
        e = float(samples[p : p + frame].abs().mean())
        if best_e is None or e < best_e:
            best, best_e = p + frame // 2, e
    return best


def chunk_bounds(samples):
    size = int(CHUNK_SECONDS * RATE)
    bounds, at = [], 0
    while samples.numel() - at > size * 1.25:
        cut = quiet_cut(samples, at + size, int(4 * RATE))
        bounds.append((at, cut))
        at = cut
    bounds.append((at, samples.numel()))
    return bounds


def cmd_embed(root, args):
    src, out = args
    say(event="progress", stage="loading", done=0, total=1)
    conv = Converter(root, choose_device())
    se, seconds = embed_of(root, conv, read_wav(src), 60.0)
    torch.save(se, out)
    say(event="done", speech_seconds=round(seconds, 2), device=conv.device)


def cmd_convert(root, args):
    src, target, out = args
    say(event="progress", stage="loading", done=0, total=1)
    device = choose_device()
    try:
        conv = Converter(root, device)
    except Exception:
        if device == "cpu":
            raise
        device = "cpu"
        conv = Converter(root, device)
    target_se = torch.load(target, map_location="cpu", weights_only=True)
    samples = read_wav(src)
    if samples.numel() < RATE // 2:
        fail("That recording is too short to convert.")
    source_se, _ = embed_of(root, conv, samples, 60.0)
    bounds = chunk_bounds(samples)
    done = []
    for i, (a, b) in enumerate(bounds):
        say(event="progress", stage="converting", done=i, total=len(bounds))
        try:
            done.append(conv.convert(samples[a:b], source_se, target_se))
        except Exception:
            if conv.device == "cpu":
                raise
            conv = Converter(root, "cpu")
            done.append(conv.convert(samples[a:b], source_se, target_se))
    result = torch.cat(done)
    write_wav(out, result)
    say(event="done", seconds=round(result.numel() / RATE, 2), chunks=len(bounds), device=conv.device)


def cmd_check(root, args):
    """Load everything once on the CPU: the install is good when this prints `done`."""
    conv = Converter(root, "cpu")
    vad = torch.jit.load(os.path.join(root, "site", "silero_vad", "data", "silero_vad.jit"), map_location="cpu")
    del vad
    say(event="done", torch=torch.__version__, sampling_rate=conv.hps.data.sampling_rate)


def main():
    if len(sys.argv) < 3:
        fail("usage: nekko_openvoice.py <pack-root> embed|convert|check ...")
    root, command, args = sys.argv[1], sys.argv[2], sys.argv[3:]
    try:
        setup(root)
        {"embed": cmd_embed, "convert": cmd_convert, "check": cmd_check}[command](root, args)
    except SystemExit:
        raise
    except Exception as e:  # one clear line for the app to show
        fail(f"{type(e).__name__}: {e}")


if __name__ == "__main__":
    main()
