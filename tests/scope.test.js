import { describe, it, expect, beforeEach } from 'vitest';
import {
  getActiveScope,
  setActiveScope,
  scopedKey,
  getScopedItem,
  setScopedItem,
  dbNameForScope
} from '../src/utils/scope.js';
import { db, openScopeDb } from '../src/db/index.js';
import { promptRepository } from '../src/db/repository.js';
import { outboxService } from '../src/db/outboxService.js';
import {
  copyLocalTablesToScope,
  copyLocalStorageToScope,
  queueAllCurrentScopeData
} from '../src/services/scopeTransfer.js';

describe('Final audit — per-user local data scoping', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('scopes data keys per user while keeping global preferences shared', () => {
    expect(scopedKey('pk_prompts_v2', 'local')).toBe('pk_prompts_v2');
    expect(scopedKey('pk_prompts_v2', 'user-a')).toBe('pk_prompts_v2@user-a');
    expect(scopedKey('pk_repositories', 'user-a')).toBe('pk_repositories@user-a');
    expect(scopedKey('pk_theme', 'user-a')).toBe('pk_theme');
    expect(scopedKey('pk_active_scope', 'user-a')).toBe('pk_active_scope');
    expect(dbNameForScope('local')).toBe('PromptKeeperDB');
    expect(dbNameForScope('user-a')).toBe('PromptKeeperDB:user-a');
  });

  it('stores scoped localStorage items without touching another user', () => {
    setScopedItem('pk_prompts_v2', '["a"]', 'user-a');
    setScopedItem('pk_prompts_v2', '["b"]', 'user-b');
    expect(getScopedItem('pk_prompts_v2', 'user-a')).toBe('["a"]');
    expect(getScopedItem('pk_prompts_v2', 'user-b')).toBe('["b"]');
    expect(localStorage.getItem('pk_prompts_v2')).toBeNull();
  });

  it('copies local tables and local storage into a target user scope', async () => {
    const targetScope = 'user-scope-test';
    const id = '99999999-1111-4111-8111-999999999999';
    await promptRepository.save({ id, title: 'Guest Prompt', body: 'Body' }, { skipOutbox: true });
    setScopedItem('pk_model_colors', JSON.stringify({ Claude: '#123456' }), 'local');

    await copyLocalTablesToScope(targetScope);
    copyLocalStorageToScope(targetScope);

    const targetDb = openScopeDb(targetScope);
    try {
      const prompts = await targetDb.prompts.toArray();
      expect(prompts.some(p => p.resourceId === id)).toBe(true);
      const resources = await targetDb.resources.toArray();
      expect(resources.some(r => r.id === id && r.type === 'prompt')).toBe(true);
    } finally {
      targetDb.close();
      await targetDb.delete();
    }
    expect(getScopedItem('pk_model_colors', targetScope)).toContain('#123456');
  });

  it('queues all current data for one-time upload', async () => {
    await db.resources.clear();
    await db.prompts.clear();
    await db.syncOutbox.clear();
    const id = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
    await promptRepository.save({ id, title: 'Upload Prompt', body: 'Body' }, { skipOutbox: true });

    await queueAllCurrentScopeData();

    const pending = await outboxService.getPendingMutations();
    expect(pending.some(m => m.entity === 'prompt' && m.entityId === id && m.operation === 'UPDATE')).toBe(true);
  });
});
