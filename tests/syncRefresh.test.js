import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { db } from '../src/db/index.js';
import { promptRepository, repositoryRepository, bookmarkRepository } from '../src/db/repository.js';
import { syncEngine } from '../src/services/syncEngine.js';
import { usePrompts } from '../src/hooks/usePrompts.js';
import { useRepositories } from '../src/hooks/useRepositories.js';
import { useBookmarks } from '../src/hooks/useBookmarks.js';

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

describe('Audit fix — UI refreshes after a sync pull', () => {
  beforeEach(async () => {
    localStorage.clear();
    localStorage.setItem('pk_storage_driver', 'indexeddb');
    await clearDb();
  });

  it('reloads prompts from IndexedDB when sync reports synced', async () => {
    const { result } = renderHook(() => usePrompts({}));

    await promptRepository.save({ title: 'Pulled prompt', body: 'Body', category: 'General', model: 'Claude' }, { skipOutbox: true });
    act(() => { syncEngine.notifyStatus('synced'); });

    await waitFor(() => {
      expect(result.current.prompts.some(p => p.title === 'Pulled prompt')).toBe(true);
    });
  });

  it('reloads repositories from IndexedDB when sync reports synced', async () => {
    const { result } = renderHook(() => useRepositories());

    await repositoryRepository.save({
      fullName: 'remote/repo',
      owner: 'remote',
      name: 'repo',
      description: 'Remote repo'
    }, { skipOutbox: true });
    act(() => { syncEngine.notifyStatus('synced'); });

    await waitFor(() => {
      expect(result.current.repositories.some(r => r.fullName === 'remote/repo')).toBe(true);
    });
  });

  it('reloads bookmarks from IndexedDB when sync reports synced', async () => {
    const { result } = renderHook(() => useBookmarks());

    await bookmarkRepository.save({
      url: 'https://remote.example.com',
      title: 'Remote bookmark',
      domain: 'remote.example.com',
      status: 'reading'
    }, { skipOutbox: true });
    act(() => { syncEngine.notifyStatus('synced'); });

    await waitFor(() => {
      expect(result.current.bookmarks.some(b => b.title === 'Remote bookmark')).toBe(true);
    });
  });
});
