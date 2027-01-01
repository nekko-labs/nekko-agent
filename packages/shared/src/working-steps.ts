/* Smart uses the chat's opening request, not its folders, tools or Git state. */

export type WorkingSteps = 'smart' | 'show' | 'fold';

export const WORKING_STEPS: ReadonlyArray<{ id: WorkingSteps; label: string; detail: string }> = [
  { id: 'smart', label: 'Smart', detail: 'Show steps for coding requests. Fold them for other conversations.' },
  { id: 'show', label: 'Always show', detail: 'Every chat shows its steps.' },
  { id: 'fold', label: 'Always fold', detail: 'Every chat folds its steps behind one summary line. Open it to see them.' },
];

export const DEFAULT_WORKING_STEPS: WorkingSteps = 'smart';

export function parseWorkingSteps(raw: unknown): WorkingSteps {
  return raw === 'show' || raw === 'fold' || raw === 'smart' ? raw : DEFAULT_WORKING_STEPS;
}

/** Conservative, local display hint. Keep in step with NekkoProtocol/WorkingSteps.swift. */
export function isCodingRequest(request: string | null | undefined): boolean {
  const prompt = (request ?? '').slice(0, 2_000).normalize('NFKC').toLowerCase();
  // Links and references can give context to any request. Likewise, referring to
  // a folder called code (or asking why its icon appeared) is not coding work.
  const text = prompt
    .replace(/https?:\/\/\S+|(?:^|\s)@[\w:.-]+/gu, ' ')
    .replace(/\b(?:access|area|country|discount|error|exit|postal|promo|qr|status|verification|zip) codes?\b|\bcode[’']? (?:folder|icon|is attached|of conduct)\b|\b(?:folder|directory) (?:called|named) [`'"“]?code\b|\battached (?:git |code )?(?:folder|repository|repo)\b/gu, ' ');
  if (/```[\w+-]*[ \t]*\n[\s\S]*?\S/.test(text)) return true;
  if (/\b[\w-]+\.(?:tsx?|jsx?|py|rs|swift|kt|java|go|rb|php|cpp|cs|sh|sql)\b/.test(text)) return true;
  if (/\b(?:refactor(?:ing)?|debug(?:ging)?|programming|source code|code|codebase|repos?|repositor(?:y|ies)|pull requests?|git|github actions|commit hash|merge conflict|type errors?|stack trace|compiler|api endpoints?|unit tests?|ci\/cd|build cache|login bug|regression tests?|typescript|javascript|python|swiftui|kotlin|sql)\b/.test(text)) return true;
  return /\b(?:fix|implement|add|remove|change|update|build|patch)\b[^.!?\n]{0,100}\b(?:app|chat icon|composer buttons?|ui|endpoint|parser|software|test suite)\b/.test(text);
}

/** Whether a chat's steps start folded. Explicit preferences always win. */
export function stepsFolded(choice: WorkingSteps, coding: boolean): boolean {
  return choice === 'fold' || (choice === 'smart' && !coding);
}
