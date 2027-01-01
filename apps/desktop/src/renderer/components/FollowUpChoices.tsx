import React from 'react';
import { inSubagent } from '@nekko-agent/shared';
import { ChevronDownIcon } from '../icons.js';

/** Older engines may only return next. Never replace missing choices with generic answers. */
export function followUpOptions(options: unknown, next: string | null): string[] {
  const source = Array.isArray(options) ? options : [];
  const seen = new Set<string>();
  const choices = source.filter((v): v is string => typeof v === 'string')
    .map(v => v.trim().replace(/\s+/g, ' ').slice(0, 120))
    .filter(v => {
      if (!v || seen.has(v.toLowerCase())) return false;
      seen.add(v.toLowerCase());
      return true;
    }).slice(0, 4);
  return choices.length ? choices : next?.trim() ? [next.trim()] : [];
}

const choiceClass = 'lifted-chip max-w-full whitespace-normal text-left text-xs [overflow-wrap:anywhere]';

/** These are suggested user messages, not an agent question or an approval request. */
export function FollowUpChoices({ options, canDelegate, onSend }: {
  options: string[];
  canDelegate: boolean;
  onSend: (text: string) => void;
}) {
  if (!options.length) return null;
  return (
    <div className="space-y-2 py-2 text-xs" role="group" aria-label="Suggested follow-ups" data-follow-up-choices>
      <div className="text-ink-faint">Suggested follow-ups</div>
      <div className="flex flex-wrap gap-2">
        {options.map(text => <button key={text} type="button" className={choiceClass} onClick={() => onSend(text)}>{text}</button>)}
        {canDelegate && <details className="max-w-full" data-follow-up-delegate>
          <summary className={`${choiceClass} list-none [&::-webkit-details-marker]:hidden`}>
            Start in a subagent <ChevronDownIcon className="lifted-chip-caret h-3 w-3 shrink-0" />
          </summary>
          <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label="Choose a suggestion to delegate">
            {options.map(text => <button key={text} type="button" className={choiceClass} onClick={() => onSend(inSubagent(text))}>{text}</button>)}
          </div>
        </details>}
      </div>
    </div>
  );
}
