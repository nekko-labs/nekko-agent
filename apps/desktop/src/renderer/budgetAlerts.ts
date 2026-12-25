/** One high-water mark per profile and scope. Replace last month's mark on rollover. */
export function budgetAlerts(storage: () => Pick<Storage, 'getItem' | 'setItem'>) {
  const memory = new Map<string, string>();
  return (profile: string, month: string, scope: string, level?: number | null) => {
    if (level !== 80 && level !== 100) return false;
    const key = 'nekko.budget.alert.' + JSON.stringify([profile, scope]);
    const mark = month + ':' + level;
    const seen = (value?: string | null) => value === mark || value === month + ':100';
    if (seen(memory.get(key))) return false;
    try {
      const store = storage();
      if (seen(store.getItem(key))) return false;
      store.setItem(key, mark);
    } catch { /* Private windows can disable storage. Keep this session's mark. */ }
    memory.set(key, mark);
    return true;
  };
}
