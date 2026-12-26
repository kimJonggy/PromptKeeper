import { describe, it, expect, beforeEach } from 'vitest';
import { db } from '../src/db/index.js';
import { outboxService } from '../src/db/outboxService.js';
import { promptRepository, deleteResourceById } from '../src/db/repository.js';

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

describe('Audit fix — bulk delete queues one operation for the matching type', () => {
  beforeEach(async () => {
    localStorage.clear();
    await clearDb();
  });

  it('deletes a prompt without queueing repo and bookmark deletes', async () => {
    const saved = await promptRepository.save({ title: 'Prompt to remove', body: 'Body' });
    await outboxService.clearOutbox();

    await deleteResourceById(saved.id);

    const pending = await outboxService.getPendingMutations();
    expect(pending.filter(m => m.operation === 'DELETE')).toHaveLength(1);
    expect(pending.find(m => m.operation === 'DELETE').entity).toBe('prompt');
    expect(await db.prompts.count()).toBe(0);
  });
});
