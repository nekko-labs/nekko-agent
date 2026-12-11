// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { SKILLS, estimateTokens, MAX_PICKED_TEXT, type SkillDef } from '@nekko-agent/shared';
import { PickedContextCard, pickedContext } from './PickedContextCard.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const skill = (name: string, template: string): SkillDef => ({ ...SKILLS[0], id: name, name, template, kind: 'prompt' });
let host: HTMLDivElement | null = null;
let root: Root | null = null;
const mount = (node: React.ReactElement) => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); act(() => root!.render(node)); };
afterEach(() => { act(() => root?.unmount()); host?.remove(); host = null; root = null; });

describe('the Context Inspector card for picked skills and saved prompts', () => {
  it('shows nothing when nothing is picked', () => {
    mount(<PickedContextCard skills={[]} prompts={[]} />);
    expect(document.querySelector('[data-inspector-prompts]')).toBeNull();
  });

  it('lists every pick and totals their tokens (what the daemon sends)', () => {
    const skills = [skill('plan', 'Make a plan.\n\n'), skill('review', 'Review the change.')];
    const prompts = [{ id: 'p1', name: 'Brief', body: ' Be brief. ' }];
    mount(<PickedContextCard skills={skills} prompts={prompts} />);
    expect(document.querySelector('[data-inspector-prompts]')!.textContent).toContain('/plan');
    expect(document.querySelector('[data-inspector-prompts]')!.textContent).toContain('Brief');
    const total = estimateTokens('Make a plan.') + estimateTokens('Review the change.') + estimateTokens('Be brief.');
    expect(pickedContext(skills, prompts)).toEqual({ tokens: total, limited: 0 });
    expect(document.querySelector('[data-picked-tokens]')!.textContent).toBe(`${total.toLocaleString()} tok`);
    expect(document.querySelector('[data-picked-limited]')).toBeNull();
  });

  it('counts only what survives the daemon\'s limits, and warns', () => {
    const long = skill('long', 'x'.repeat(MAX_PICKED_TEXT * 2));
    const { tokens, limited } = pickedContext([long], []);
    expect(limited).toBe(1);
    expect(tokens).toBeLessThan(estimateTokens(long.template));
    mount(<PickedContextCard skills={[long]} prompts={[]} />);
    expect(document.querySelector('[data-picked-limited]')!.textContent).toContain('over the limit');
  });
});
