import { describe, it, expect, beforeEach, vi } from 'vitest';
import { db } from '../src/db/index.js';
import { outboxService } from '../src/db/outboxService.js';
import { promptRepository } from '../src/db/repository.js';
import { createFakeSupabase } from './helpers/fakeSupabase.js';

const fakeRef = vi.hoisted(() => ({ current: null }));

vi.mock('../src/services/supabaseClient.js', () => ({
  isSupabaseConfigured: () => true,
  supabase: {
    from: (table) => fakeRef.current.from(table),
  },
  getCurrentUser: async () => {
    if (fakeRef.current.state.delayMs) {
      await new Promise(r => setTimeout(r, fakeRef.current.state.delayMs));
    }
    return fakeRef.current.state.user;
  },
  getCachedUserId: () => fakeRef.current?.state.user?.id ?? null,
}));

import { syncEngine, LAST_PULLED_KEY } from '../src/services/syncEngine.js';

async function clearDb() {
  await db.resources.clear();
  await db.prompts.clear();
  await db.repositories.clear();
  await db.bookmarks.clear();
  await db.collections.clear();
  await db.resourceCollections.clear();
  await db.promptVersions.clear();
  await db.syncOutbox.clear();
}

describe('Audit fixes — Task 1: outbox, lock, status, user scoping', () => {
  let fake;

  beforeEach(async () => {
    fake = createFakeSupabase();
    fakeRef.current = fake;
    localStorage.clear();
    syncEngine.isSyncing = false;
    await clearDb();
  });

  it('resets retryCount and failed status when a newer edit is merged into the outbox item', async () => {
    const opId = await outboxService.queueMutation({
      entity: 'prompt',
      entityId: 'p-retry',
      operation: 'UPDATE',
      payload: { title: 'Old' }
    });
    await outboxService.markMutationFailed(opId, 'network');
    await outboxService.markMutationFailed(opId, 'network');

    await outboxService.queueMutation({
      entity: 'prompt',
      entityId: 'p-retry',
      operation: 'UPDATE',
      payload: { title: 'New' }
    });

    const item = await db.syncOutbox.get(opId);
    expect(item.retryCount).toBe(0);
    expect(item.status).toBe('pending');
    expect(item.lastError).toBeNull();
    expect(item.payload.title).toBe('New');
  });

  it('tags queued mutations with the signed-in user id', async () => {
    const opId = await outboxService.queueMutation({
      entity: 'prompt',
      entityId: 'p-owned',
      operation: 'UPDATE',
      payload: { title: 'Owned' }
    });
    const item = await db.syncOutbox.get(opId);
    expect(item.userId).toBe('user-1');
  });

  it('does not push another account\'s pending outbox item into the current account', async () => {
    fake.state.user = { id: 'user-a' };
    const opId = await outboxService.queueMutation({
      entity: 'prompt',
      entityId: '11111111-1111-4111-8111-111111111111',
      operation: 'UPDATE',
      payload: { id: '11111111-1111-4111-8111-111111111111', title: 'User A prompt', body: 'A', updatedAt: Date.now() }
    });

    fake.state.user = { id: 'user-b' };
    await syncEngine.syncNow();

    expect(fake.tables.prompts || []).toHaveLength(0);
    expect(await db.syncOutbox.get(opId)).toBeDefined();
  });

  it('only runs one sync cycle when two syncs are started at the same time', async () => {
    await promptRepository.save({ title: 'Race prompt', body: 'Body' });
    fake.state.delayMs = 5;

    await Promise.all([syncEngine.syncNow(), syncEngine.syncNow()]);

    const promptWrites = fake.state.writes.filter(w => w.table === 'prompts' && w.action === 'upsert');
    expect(promptWrites).toHaveLength(1);
  });

  it('reports an error status when a push fails instead of claiming synced', async () => {
    await promptRepository.save({ title: 'Will fail', body: 'Body' });
    fake.failWith(({ table, action }) => table === 'prompts' && action === 'upsert');

    const result = await syncEngine.syncNow();

    expect(result.error).toBeTruthy();
    expect(syncEngine.getState().status).toBe('error');
  });

  it('stores the pull cursor separate from the shared legacy key', async () => {
    fake.state.now = () => '2026-01-01T00:00:01.000Z';
    fake.tables.resources = [{
      id: '22222222-2222-4222-8222-222222222222',
      user_id: 'user-1',
      type: 'prompt',
      title: 'Remote prompt',
      fav: false,
      is_deleted: false,
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:01.000Z'
    }];
    fake.tables.prompts = [{
      resource_id: '22222222-2222-4222-8222-222222222222',
      user_id: 'user-1',
      title: 'Remote prompt',
      body: 'Remote body',
      category: 'General',
      model: 'Universal',
      tags: [],
      uses: 0,
      current_version: 1
    }];

    await syncEngine.syncNow();

    expect(localStorage.getItem(`${LAST_PULLED_KEY}:user-1`)).toBe('2026-01-01T00:00:01.000Z');
    expect(localStorage.getItem(LAST_PULLED_KEY)).toBeNull();
  });
});
