import { describe, it, expect, beforeEach, vi } from 'vitest';
import { db } from '../src/db/index.js';
import { outboxService } from '../src/db/outboxService.js';
import { promptRepository, repositoryRepository, bookmarkRepository, collectionRepository } from '../src/db/repository.js';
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

  it('pushes and pulls prompt extras, pin/status, createdAt, and version history', async () => {
    const created = 1700000000000;
    const saved = await promptRepository.save({
      title: 'Rich Prompt',
      body: 'Body {{x}}',
      category: 'General',
      model: 'Claude',
      color: '#f59e0b',
      tags: ['a'],
      created,
      presets: [{ name: 'Preset 1' }],
      variableConfig: { types: { x: 'text' }, options: {} },
      history: [1, 2],
      isPinned: true,
      status: 'archived',
      versions: [{ version: 1, title: 'Old Title', body: 'Old body', note: 'v1', timestamp: 1700000000000 }]
    });

    await syncEngine.syncNow();

    const cloudPrompt = (fake.tables.prompts || []).find(p => p.resource_id === saved.id);
    expect(cloudPrompt.presets).toEqual([{ name: 'Preset 1' }]);
    expect(cloudPrompt.variable_config).toEqual({ types: { x: 'text' }, options: {} });
    expect(cloudPrompt.history).toEqual([1, 2]);
    expect(cloudPrompt.is_pinned).toBe(true);
    expect(cloudPrompt.status).toBe('archived');
    expect(cloudPrompt.color).toBe('#f59e0b');
    expect(fake.tables.prompt_versions).toHaveLength(1);
    const cloudRes = fake.tables.resources.find(r => r.id === saved.id);
    expect(cloudRes.created_at).toBe(new Date(created).toISOString());

    const remoteId = '55555555-5555-4555-8555-555555555555';
    await clearDb();
    localStorage.clear();
    localStorage.setItem(`${LAST_PULLED_KEY}:user-1`, '2026-01-01T00:00:00.000Z');
    fake.tables.resources = [{
      id: remoteId, user_id: 'user-1', type: 'prompt', title: 'Pulled Rich', fav: true,
      is_deleted: false, created_at: '2025-12-31T00:00:00.000Z', updated_at: '2026-01-02T00:00:00.000Z'
    }];
    fake.tables.prompts = [{
      resource_id: remoteId, user_id: 'user-1', legacy_id: 'legacy-1', category: 'General',
      model: 'Claude', tags: ['a'], uses: 2, current_version: 2, body: 'Pulled body', notes: 'n',
      thumbnail: null, images: [], presets: [{ name: 'P' }],
      variable_config: { types: { x: 'url' }, options: {} }, linked_prompt_id: null,
      linked_repo_ids: [], history: [1, 2], is_pinned: true, status: 'archived', color: '#22c55e'
    }];
    fake.tables.prompt_versions = [{
      id: '66666666-6666-4666-8666-666666666666', prompt_id: remoteId, user_id: 'user-1',
      version_number: 1, title: 'Old', body: 'Old body', notes: '', commit_message: 'v1',
      created_at: '2025-12-30T00:00:00.000Z'
    }];

    await syncEngine.syncNow();

    const local = (await promptRepository.getAll())[0];
    expect(local.title).toBe('Pulled Rich');
    expect(local.presets).toEqual([{ name: 'P' }]);
    expect(local.variableConfig).toEqual({ types: { x: 'url' }, options: {} });
    expect(local.history).toEqual([1, 2]);
    expect(local.isPinned).toBe(true);
    expect(local.status).toBe('archived');
    expect(local.color).toBe('#22c55e');
    expect(local.created).toBe(Date.parse('2025-12-31T00:00:00.000Z'));
    expect(local.versions).toHaveLength(1);
    expect(local.versions[0].title).toBe('Old');
  });

  it('pushes and pulls bookmarks with their full fields', async () => {
    const saved = await bookmarkRepository.save({
      url: 'https://example.com/docs',
      title: 'Example Docs',
      description: 'Desc',
      personalNotes: 'My note',
      domain: 'example.com',
      category: 'Tools',
      tags: ['docs'],
      status: 'reading',
      isPinned: true,
      isFavorite: true,
      createdAt: 1700000000000
    });

    await syncEngine.syncNow();

    const cloudRes = fake.tables.resources.find(r => r.id === saved.id);
    expect(cloudRes?.type).toBe('bookmark');
    const cloudBm = (fake.tables.bookmarks || []).find(b => b.resource_id === saved.id);
    expect(cloudBm?.url).toBe('https://example.com/docs');
    expect(cloudBm?.personal_notes).toBe('My note');

    await clearDb();
    localStorage.clear();
    await syncEngine.syncNow();

    const local = (await bookmarkRepository.getAll())[0];
    expect(local.url).toBe('https://example.com/docs');
    expect(local.title).toBe('Example Docs');
    expect(local.personalNotes).toBe('My note');
    expect(local.status).toBe('reading');
    expect(local.isPinned).toBe(true);
    expect(local.isFavorite).toBe(true);
  });

  it('soft-deletes on push and removes local rows when the cloud tombstone is pulled', async () => {
    const saved = await promptRepository.save({ title: 'Delete me', body: 'x' });
    await syncEngine.syncNow();

    await promptRepository.delete(saved.id);
    await syncEngine.syncNow();

    const cloudRes = fake.tables.resources.find(r => r.id === saved.id);
    expect(cloudRes).toBeDefined();
    expect(cloudRes.is_deleted).toBe(true);

    await clearDb();
    await promptRepository.save({ id: saved.id, title: 'Still local', body: 'x' }, { skipOutbox: true });
    localStorage.setItem(`${LAST_PULLED_KEY}:user-1`, '2020-01-01T00:00:00.000Z');

    await syncEngine.syncNow();

    expect(await promptRepository.getAll()).toHaveLength(0);
  });

  it('keeps the outbox item when a delete request fails', async () => {
    const saved = await promptRepository.save({ title: 'Delete fail', body: 'x' });
    await syncEngine.syncNow();
    await promptRepository.delete(saved.id);
    fake.failWith(({ table, action }) => table === 'resources' && action === 'update');

    const result = await syncEngine.syncNow();

    expect(result.error).toBeTruthy();
    expect(await outboxService.getOutboxCount()).toBeGreaterThan(0);
  });

  it('pushes repository updated_at from the edit time, not lastSyncedAt', async () => {
    fake.state.useServerClock = false;
    const saved = await repositoryRepository.save({
      fullName: 'owner/repo',
      owner: 'owner',
      name: 'repo',
      lastSyncedAt: Date.parse('2020-01-01T00:00:00.000Z'),
      savedAt: 1700000000000
    });

    await syncEngine.syncNow();

    const cloudRes = fake.tables.resources.find(r => r.id === saved.id);
    expect(cloudRes.updated_at).toBe(new Date(saved.updatedAt).toISOString());
  });

  it('does not advance the pull cursor when a prompt fetch fails, and retries next cycle', async () => {
    const remoteId = '77777777-7777-4777-8777-777777777777';
    localStorage.setItem(`${LAST_PULLED_KEY}:user-1`, '2026-01-01T00:00:00.000Z');
    fake.tables.resources = [{
      id: remoteId, user_id: 'user-1', type: 'prompt', title: 'Remote prompt', fav: false,
      is_deleted: false, created_at: '2025-12-31T00:00:00.000Z', updated_at: '2026-01-02T00:00:00.000Z'
    }];
    fake.tables.prompts = [{
      resource_id: remoteId, user_id: 'user-1', legacy_id: 'x', category: 'General', model: 'Claude',
      tags: [], uses: 0, current_version: 1, body: 'Body', notes: '', thumbnail: null, images: [],
      presets: [], variable_config: null, linked_prompt_id: null, linked_repo_ids: [], history: []
    }];
    fake.failWith(({ table, action }) => table === 'prompts' && action === 'select');

    const first = await syncEngine.syncNow();
    expect(first.error).toBeTruthy();
    expect(localStorage.getItem(`${LAST_PULLED_KEY}:user-1`)).toBe('2026-01-01T00:00:00.000Z');

    fake.state.failures = [];
    const second = await syncEngine.syncNow();
    expect(second.error).toBeUndefined();
    expect((await promptRepository.getAll())[0]?.title).toBe('Remote prompt');
  });

  it('keeps a conflict copy when a local repo edit conflicts with a remote change', async () => {
    const saved = await repositoryRepository.save({
      fullName: 'owner/conflict',
      owner: 'owner',
      name: 'conflict',
      personalNotes: 'local edit',
      lastSyncedAt: 1700000000000
    });
    const id = saved.id;
    fake.failWith(({ table, action }) => table === 'repositories' && action === 'upsert');
    localStorage.setItem(`${LAST_PULLED_KEY}:user-1`, '2026-01-01T00:00:00.000Z');
    fake.tables.resources = [{
      id, user_id: 'user-1', type: 'repo', title: 'owner/conflict', fav: false,
      is_deleted: false, created_at: '2025-12-31T00:00:00.000Z', updated_at: '2026-01-02T00:00:00.000Z'
    }];
    fake.tables.repositories = [{
      resource_id: id, user_id: 'user-1', owner: 'owner', name: 'conflict',
      full_name: 'owner/conflict', canonical_url: 'https://github.com/owner/conflict',
      description: 'remote desc', primary_language: 'JS', topics: [], stars: 5, forks: 1,
      open_issues: 0, license: null, status: 'inbox', personal_notes: 'remote edit',
      tags: [], is_pinned: false, default_branch: 'main'
    }];

    await syncEngine.syncNow();

    const all = await repositoryRepository.getAll();
    expect(all).toHaveLength(2);
    expect(all.some(r => r.personalNotes === 'local edit')).toBe(true);
    expect(all.some(r => r.tags?.includes('sync-conflict') && r.personalNotes?.includes('remote edit'))).toBe(true);
  });

  it('pushes and pulls collections and resource links', async () => {
    const prompt = await promptRepository.save({ title: 'Linked prompt', body: 'Body' });
    const col = await collectionRepository.save({ name: 'Work', color: '#123456', position: 2 });
    await collectionRepository.link(prompt.id, col.id);

    await syncEngine.syncNow();

    const cloudCol = (fake.tables.collections || []).find(c => c.id === col.id);
    expect(cloudCol).toMatchObject({ name: 'Work', color: '#123456', position: 2, is_deleted: false });
    expect(fake.tables.resource_collections).toHaveLength(1);
    expect(fake.tables.resource_collections[0].resource_id).toBe(prompt.id);
    expect(fake.tables.resource_collections[0].collection_id).toBe(col.id);

    await clearDb();
    localStorage.clear();
    await syncEngine.syncNow();

    expect((await collectionRepository.getAll()).some(c => c.name === 'Work')).toBe(true);
    const links = await db.resourceCollections.toArray();
    expect(links).toHaveLength(1);
    expect(links[0].resourceId).toBe(prompt.id);
    expect(links[0].collectionId).toBe(col.id);

    await collectionRepository.unlink(prompt.id, col.id);
    await syncEngine.syncNow();
    expect(fake.tables.resource_collections).toHaveLength(1);
    expect(fake.tables.resource_collections[0].is_deleted).toBe(true);

    // Simulate another device that still has the link; pull tombstone removes it.
    await db.resourceCollections.put({ resourceId: prompt.id, collectionId: col.id, addedAt: Date.now() });
    await syncEngine.syncNow();
    expect(await db.resourceCollections.count()).toBe(0);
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
