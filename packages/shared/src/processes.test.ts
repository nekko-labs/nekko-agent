import { describe, expect, it } from 'vitest';
import { chatGroups, formatProcessCpu, processesTotal, type ProcessesView } from './processes.js';

const view: ProcessesView = {
  window: { bytes: 1000, cpu: 1, count: 5 },
  service: { bytes: 400, cpu: 0.5, count: 2, processes: [] },
  groups: [
    { owner: { kind: 'chat', sessionId: 'c1' }, app: 'Claude Code', bytes: 700, cpu: 3, count: 4, processes: [] },
    { owner: { kind: 'model', modelId: 'qwen' }, bytes: 900, cpu: 0, count: 1, processes: [] },
  ],
};

describe('processes', () => {
  it('totals the window, the service and every group', () => {
    expect(processesTotal(view)).toEqual({ bytes: 3000, cpu: 4.5, count: 12 });
    expect(processesTotal({ ...view, window: undefined })).toEqual({ bytes: 2000, cpu: 3.5, count: 7 });
  });

  it('finds a chat\'s group by its id', () => {
    const chats = chatGroups(view);
    expect([...chats.keys()]).toEqual(['c1']);
    expect(chats.get('c1')?.app).toBe('Claude Code');
  });

  it('writes CPU the way the monitors do', () => {
    expect(formatProcessCpu(0)).toBe('');
    expect(formatProcessCpu(0.04)).toBe('<0.1%');
    expect(formatProcessCpu(2.345)).toBe('2.3%');
    expect(formatProcessCpu(42.6)).toBe('43%');
  });
});
