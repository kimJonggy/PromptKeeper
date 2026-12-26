import { describe, it, expect, vi, afterEach } from 'vitest';
import { syncEngine } from '../src/services/syncEngine.js';

describe('Final audit — mobile/browser resume triggers sync', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('calls syncNow when the app becomes visible again', async () => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    const spy = vi.spyOn(syncEngine, 'syncNow').mockResolvedValue({ pushed: 0, pulled: 0 });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(spy).toHaveBeenCalled();
  });
});
