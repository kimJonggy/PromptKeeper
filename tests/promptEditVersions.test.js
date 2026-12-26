import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { usePrompts } from '../src/hooks/usePrompts.js';
import { promptRepository } from '../src/db/repository.js';
import { db } from '../src/db/index.js';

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

describe('Final audit — prompt editing and version history', () => {
  beforeEach(async () => {
    localStorage.clear();
    await clearDb();
  });

  it('updates a prompt when called with (id, updates) and saves to IndexedDB', async () => {
    const { result } = renderHook(() => usePrompts({}));
    const id = '11111111-1111-4111-8111-111111111111';

    act(() => {
      result.current.savePrompt({ id, title: 'Old Title', body: 'Body', category: 'General', model: 'Claude' });
    });
    act(() => {
      result.current.updatePrompt(id, { title: 'New Title', notes: 'Updated note' });
    });

    expect(result.current.prompts[0].title).toBe('New Title');
    expect(result.current.prompts[0].notes).toBe('Updated note');

    await new Promise(r => setTimeout(r, 30));
    const stored = (await promptRepository.getAll())[0];
    expect(stored.title).toBe('New Title');
    expect(stored.notes).toBe('Updated note');
  });

  it('still accepts a full prompt object', async () => {
    const { result } = renderHook(() => usePrompts({}));
    const id = '22222222-2222-4222-8222-222222222222';

    act(() => {
      result.current.savePrompt({ id, title: 'Object Title', body: 'Body' });
    });
    act(() => {
      result.current.updatePrompt({ ...result.current.prompts[0], title: 'Object Title 2' });
    });

    expect(result.current.prompts[0].title).toBe('Object Title 2');
  });

  it('does not duplicate version rows when saving the same snapshot list twice', async () => {
    const id = '33333333-3333-4333-8333-333333333333';
    const versions = [
      { version: 1, title: 'Old', body: 'Old body', timestamp: 1700000000000, note: 'v1' }
    ];

    await promptRepository.save({ id, title: 'Prompt', body: 'Body', versions });
    await promptRepository.save({ id, title: 'Prompt 2', body: 'Body 2', versions });

    expect(await db.promptVersions.count()).toBe(1);
  });

  it('keeps unique version snapshots when editing through the hook', async () => {
    const { result } = renderHook(() => usePrompts({}));
    const id = '44444444-4444-4444-8444-444444444444';

    act(() => {
      result.current.savePrompt({ id, title: 'V0', body: 'Body 0' });
    });
    act(() => {
      result.current.savePrompt({ id, title: 'V1', body: 'Body 1' });
    });
    act(() => {
      result.current.savePrompt({ id, title: 'V2', body: 'Body 2' });
    });
    await new Promise(r => setTimeout(r, 40));

    const stored = (await promptRepository.getAll())[0];
    expect(stored.versions).toHaveLength(2);
    const uniqueIds = new Set(stored.versions.map(v => v.id));
    expect(uniqueIds.size).toBe(2);
  });
});
