/** Y approves, N and Escape deny, while focus is inside the prompt. */
export function handleApprovalKey(e: Pick<React.KeyboardEvent, 'key' | 'preventDefault'>, decide: (ok: boolean) => void) {
  if (e.key === 'y' || e.key === 'Y') { e.preventDefault(); decide(true); }
  else if (e.key === 'n' || e.key === 'N' || e.key === 'Escape') { e.preventDefault(); decide(false); }
}
