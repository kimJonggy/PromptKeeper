import { describe, it, expect, beforeEach } from 'vitest';
import { db } from '../src/db/index.js';
import {
  promptRepository,
  repositoryRepository,
  bookmarkRepository,
  collectionRepository,
  replaceVaultImport,
  collectionIdFromName
} from '../src/db/repository.js';
import { outboxService } from '../src/db/outboxService.js';
import { applyOnboardingChoice } from '../src/services/onboardingService.js';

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

describe('Final audit — onboarding demo persistence', () => {
  beforeEach(async () => {
    localStorage.clear();
    await clearDb();
  });

  it('persists demo prompts to IndexedDB and outbox so they sync', async () => {
    let statePrompts = [];
    await applyOnboardingChoice('demo', (prompts) => { statePrompts = prompts; });

    expect(statePrompts).toHaveLength(10);
    expect(await db.prompts.count()).toBe(10);
    expect(await outboxService.getOutboxCount()).toBeGreaterThanOrEqual(10);
  });
});

describe('Final audit — full vault replace restore', () => {
  beforeEach(async () => {
    localStorage.clear();
    await clearDb();
  });

  it('replaces old resources, queues their deletes, and restores collection links', async () => {
    const oldPromptId = '66666666-6666-4666-8666-666666666666';
    const oldBookmarkId = '77777777-7777-4777-8777-777777777777';
    await promptRepository.save({ id: oldPromptId, title: 'Old Prompt', body: 'Old' });
    await bookmarkRepository.save({ id: oldBookmarkId, url: 'https://old.example.com', title: 'Old Bookmark' });
    await collectionRepository.save({ id: collectionIdFromName('Old'), name: 'Old' });
    await outboxService.clearOutbox();

    const backupPromptId = '88888888-8888-4888-8888-888888888888';
    const result = await replaceVaultImport({
      prompts: [{
        id: backupPromptId,
        title: 'Backup Prompt',
        body: 'Restored body',
        category: 'Work',
        collections: ['Work', 'Extra']
      }],
      repositories: [],
      bookmarks: []
    });

    expect(result.prompts).toHaveLength(1);
    const prompts = await promptRepository.getAll();
    expect(prompts).toHaveLength(1);
    expect(prompts[0].title).toBe('Backup Prompt');
    expect(prompts[0].collections).toEqual(expect.arrayContaining(['Work', 'Extra']));
    expect(await bookmarkRepository.getAll()).toHaveLength(0);

    const links = await db.resourceCollections.where('resourceId').equals(backupPromptId).toArray();
    expect(links.map(l => l.collectionId)).toEqual(expect.arrayContaining([
      collectionIdFromName('Work'),
      collectionIdFromName('Extra')
    ]));

    const pending = await outboxService.getPendingMutations();
    expect(pending.some(m => m.operation === 'DELETE' && m.entity === 'prompt' && m.entityId === oldPromptId)).toBe(true);
    expect(pending.some(m => m.operation === 'DELETE' && m.entity === 'bookmark' && m.entityId === oldBookmarkId)).toBe(true);
  });
});
