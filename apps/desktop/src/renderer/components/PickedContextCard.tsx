import React from 'react';
import { estimateTokens, limitPickedTexts, type PromptTemplate, type SkillDef } from '@nekko-agent/shared';

/**
 * What a chat's picked skills and saved prompts add to its system prompt, as the
 * daemon sends it: each text held to the daemon's limits (`limitPickedTexts`), so
 * the token count is of what goes out, and `limited` says how many were cut.
 */
export function pickedContext(skills: readonly Pick<SkillDef, 'template'>[], prompts: readonly Pick<PromptTemplate, 'body'>[]): { tokens: number; limited: number } {
  const held = limitPickedTexts(skills.map((k) => k.template.trimEnd()), prompts.map((p) => p.body.trim()));
  return { tokens: [...held.skills, ...held.prompts].reduce((n, t) => n + estimateTokens(t), 0), limited: held.limited };
}

/** The Context Inspector's card for the chat's picked skills and saved prompts, with their tokens and a warning when the daemon cuts any. */
export function PickedContextCard({ skills, prompts }: { skills: readonly SkillDef[]; prompts: readonly PromptTemplate[] }) {
  if (!skills.length && !prompts.length) return null;
  const { tokens, limited } = pickedContext(skills, prompts);
  return (
    <div className="rounded-xl border border-accent/40 p-3" style={{ background: 'var(--accent-soft)' }} data-inspector-prompts>
      <div className="flex items-center justify-between gap-2">
        <span className="flex flex-wrap gap-1">
          {skills.map((k) => <span key={k.name} className="skill-pill text-xs" title={k.description}><span className="skill-pill-slash">/</span>{k.name}</span>)}
          {prompts.map((p) => <span key={p.id} className="skill-pill text-xs" title={p.body}>{p.name}</span>)}
        </span>
        <span className="shrink-0 text-2xs font-medium text-accent" data-picked-tokens>{tokens.toLocaleString()} tok</span>
      </div>
      <p className="mt-1 text-2xs text-ink-faint">Saved skills and prompts in this chat's system prompt on every reply.</p>
      {limited > 0 && (
        <p className="mt-1 text-2xs text-(--warning)" role="status" data-picked-limited>
          {limited} {limited === 1 ? 'text is' : 'texts are'} over the limit (16 KB each, 64 KB in all), so Nekko cuts {limited === 1 ? 'it' : 'them'} short or leaves {limited === 1 ? 'it' : 'them'} out.
        </p>
      )}
    </div>
  );
}
