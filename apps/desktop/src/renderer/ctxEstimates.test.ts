import { afterEach, describe, expect, it } from 'vitest';
import { setSessionCtxEstimate, useCtxEstimates } from './ctxEstimates.js';

describe('context estimates', () => {
  afterEach(() => useCtxEstimates.setState({}, true));

  it('keeps one figure per chat and forgets only the chat that closed', () => {
    setSessionCtxEstimate('a', 10);
    setSessionCtxEstimate('b', 20);
    setSessionCtxEstimate('a', null);
    expect(useCtxEstimates.getState()).toEqual({ b: 20 });
  });

  it('tells nobody when nothing changed', () => {
    setSessionCtxEstimate('a', 10);
    let calls = 0;
    const off = useCtxEstimates.subscribe(() => { calls++; });
    setSessionCtxEstimate('a', 10);
    setSessionCtxEstimate('gone', null);
    off();
    expect(calls).toBe(0);
  });
});
