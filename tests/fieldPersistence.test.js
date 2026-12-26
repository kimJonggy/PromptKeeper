import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { db } from '../src/db/index.js';
import {
  promptRepository,
  repositoryRepository,
  bookmarkRepository,
  collectionRepository
} from '../src/db/repository.js';
import { useModels } from '../src/hooks/useModels.js';
import { useCollections } from '../src/hooks/useCollections.js';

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

describe('Final audit — dropped fields and model/category persistence', () => {
  beforeEach(async () => {
    localStorage.clear();
    await clearDb();
  });

  it('persists prompt card color', async () => {
    await promptRepository.save({ title: 'Colored Prompt', body: 'Body', color: '#f59e0b' });
    const stored = (await promptRepository.getAll())[0];
    expect(stored.color).toBe('#f59e0b');
  });

  it('persists repository color, custom title, subcategory, category, and latest release', async () => {
    await repositoryRepository.save({
      fullName: 'owner/repo',
      owner: 'owner',
      name: 'repo',
      color: '#123456',
      customTitle: 'My Renamed Repo',
      subCategory: 'Frontend',
      category: 'Frontend',
      latestRelease: 'v2.1.0'
    });
    const stored = (await repositoryRepository.getAll())[0];
    expect(stored.color).toBe('#123456');
    expect(stored.customTitle).toBe('My Renamed Repo');
    expect(stored.subCategory).toBe('Frontend');
    expect(stored.category).toBe('Frontend');
    expect(stored.latestRelease).toBe('v2.1.0');
  });

  it('persists bookmark color and subcategory', async () => {
    await bookmarkRepository.save({
      url: 'https://example.com',
      title: 'Example',
      color: '#abcdef',
      subCategory: 'Docs',
      category: 'Docs'
    });
    const stored = (await bookmarkRepository.getAll())[0];
    expect(stored.color).toBe('#abcdef');
    expect(stored.subCategory).toBe('Docs');
  });

  it('persists model rename to affected prompts', async () => {
    const id = '55555555-5555-4555-8555-555555555555';
    await promptRepository.save({ id, title: 'Prompt', body: 'Body', model: 'Claude' });
    let prompts = [{ id, title: 'Prompt', body: 'Body', model: 'Claude' }];
    const setPrompts = vi.fn(updater => {
      prompts = typeof updater === 'function' ? updater(prompts) : updater;
    });

    const { result } = renderHook(() => useModels({ prompts, setPrompts }));
    act(() => {
      result.current.renameModel('Claude', 'Anthropic');
    });

    expect(prompts[0].model).toBe('Anthropic');
    await new Promise(r => setTimeout(r, 30));
    expect((await promptRepository.getAll())[0].model).toBe('Anthropic');
  });

  it('persists category color changes to the collection record', async () => {
    const { result } = renderHook(() => useCollections({}));
    act(() => {
      result.current.updateCollectionColor('Coding', '#22c55e');
    });
    await new Promise(r => setTimeout(r, 30));
    const col = await collectionRepository.getAll();
    const coding = col.find(c => c.name === 'Coding');
    expect(coding?.color).toBe('#22c55e');
  });
});
