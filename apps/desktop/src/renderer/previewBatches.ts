import { useEffect, useState, type RefObject } from 'react';

export type Proximity = 'visible' | 'near' | 'away';

/** Only the next couple of rows can compete for idle time. A second observer
 * promotes a queued item when it actually enters the scrollport. */
export function useProximity(ref: RefObject<HTMLElement | null>, enabled: boolean): Proximity {
  const [position, setPosition] = useState<Proximity>(typeof IntersectionObserver === 'undefined' ? 'visible' : 'away');
  useEffect(() => {
    const el = ref.current;
    if (!enabled || !el || typeof IntersectionObserver === 'undefined') return;
    let visible = false, near = false;
    const update = () => setPosition(visible ? 'visible' : near ? 'near' : 'away');
    const viewport = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; update(); });
    const ahead = new IntersectionObserver(([entry]) => { near = entry.isIntersecting; update(); }, {
      root: el.closest('.overflow-y-auto, .overflow-auto'), rootMargin: '420px 0px', scrollMargin: '420px 0px',
    } as IntersectionObserverInit);
    viewport.observe(el);
    ahead.observe(el);
    return () => { viewport.disconnect(); ahead.disconnect(); };
  }, [enabled, ref]);
  return enabled ? position : 'away';
}

/** Rows and tiles requesting the same revision share one job, including while
 * in flight. Only unused queue entries can be cancelled. An idle batch never
 * takes the last slot, leaving room for newly visible cards. */
export function previewBatches<T, R>(limit: number, read: (items: T[]) => Promise<(R | null)[]>) {
  type Job = { item: T; listeners: Map<(r: R | null) => void, Proximity>; running: boolean };
  const jobs = new Map<string, Job>();
  let active = 0, scheduled = false, idle = false;
  function schedule() {
    if (scheduled || active >= 2) return;
    scheduled = true;
    setTimeout(() => { scheduled = false; drain(false); }, 8);
  }
  function drain(background: boolean) {
    if (active >= 2) return;
    const urgent: [string, Job][] = [], nearby: [string, Job][] = [];
    for (const pair of jobs) {
      const job = pair[1];
      if (job.running || !job.listeners.size) continue;
      ([...job.listeners.values()].includes('visible') ? urgent : nearby).push(pair);
    }
    if (!urgent.length && (!background || active)) {
      if (!idle && !active && nearby.length) {
        idle = true;
        const run = () => { idle = false; drain(true); };
        if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 600 });
        else setTimeout(run, 80);
      }
      return;
    }
    const batch = (urgent.length ? urgent : nearby).slice(0, limit);
    if (!batch.length) return;
    for (const [, job] of batch) job.running = true;
    active++;
    void read(batch.map(([, job]) => job.item)).catch(() => []).then(values => {
      active--;
      batch.forEach(([key, job], i) => {
        jobs.delete(key);
        for (const receive of job.listeners.keys()) receive(values[i] ?? null);
      });
      drain(false);
    });
    if (urgent.length > limit) drain(false);
  }
  return (key: string, item: T, priority: Proximity, receive: (r: R | null) => void) => {
    if (priority === 'away') return () => {};
    const job: Job = jobs.get(key) ?? { item, listeners: new Map(), running: false };
    job.listeners.set(receive, priority);
    jobs.set(key, job);
    schedule();
    return () => {
      job.listeners.delete(receive);
      if (!job.running && !job.listeners.size && jobs.get(key) === job) jobs.delete(key);
    };
  };
}
