import { db, isIndexedDBSupported, openScopeDb } from '../db/index.js';
import { outboxService } from '../db/outboxService.js';
import {
  promptRepository,
  repositoryRepository,
  bookmarkRepository,
  collectionRepository
} from '../db/repository.js';
import {
  SCOPED_DATA_KEYS,
  getActiveScope,
  getScopedItem,
  setScopedItem
} from '../utils/scope.js';

const TABLES = [
  'resources',
  'prompts',
  'repositories',
  'bookmarks',
  'collections',
  'resourceCollections',
  'promptVersions'
];

/**
 * Copies all data tables from the local/guest scope DB into a user-scope DB.
 */
export async function copyLocalTablesToScope(targetScope) {
  if (!isIndexedDBSupported() || !targetScope || targetScope === 'local') return;

  const source = openScopeDb('local');
  const target = openScopeDb(targetScope);
  try {
    const data = {};
    for (const name of TABLES) {
      data[name] = await source.table(name).toArray();
    }
    await target.transaction('rw', TABLES.map(name => target.table(name)), async () => {
      for (const name of TABLES) {
        if (data[name].length > 0) {
          await target.table(name).bulkPut(data[name]);
        }
      }
    });
  } finally {
    source.close();
    target.close();
  }
}

/**
 * Copies scoped localStorage data keys from local to a user scope.
 */
export function copyLocalStorageToScope(targetScope) {
  if (!targetScope || targetScope === 'local') return;
  for (const key of SCOPED_DATA_KEYS) {
    const value = getScopedItem(key, 'local');
    if (value !== null) setScopedItem(key, value, targetScope);
  }
}

/**
 * Queues all resources, collections, and links currently in the active scope
 * for upload through the normal outbox.
 */
export async function queueAllCurrentScopeData() {
  if (!isIndexedDBSupported()) return;

  const prompts = await promptRepository.getAll();
  for (const p of prompts) {
    await outboxService.queueMutation({
      entity: 'prompt',
      entityId: p.id,
      operation: 'UPDATE',
      payload: p
    });
  }

  const repositories = await repositoryRepository.getAll();
  for (const r of repositories) {
    await outboxService.queueMutation({
      entity: 'repo',
      entityId: r.id,
      operation: 'UPDATE',
      payload: r
    });
  }

  const bookmarks = await bookmarkRepository.getAll();
  for (const b of bookmarks) {
    await outboxService.queueMutation({
      entity: 'bookmark',
      entityId: b.id,
      operation: 'UPDATE',
      payload: b
    });
  }

  const collections = await collectionRepository.getAll();
  for (const c of collections) {
    await outboxService.queueMutation({
      entity: 'collection',
      entityId: c.id,
      operation: 'UPDATE',
      payload: c
    });
  }

  const links = await db.resourceCollections.toArray();
  for (const l of links) {
    await outboxService.queueMutation({
      entity: 'link',
      entityId: `${l.resourceId}::${l.collectionId}`,
      operation: 'INSERT',
      payload: { resourceId: l.resourceId, collectionId: l.collectionId }
    });
  }
}

/**
 * Called after reload into a user scope when the user chose to upload local data.
 */
export async function copyLocalScopeToCurrentScope() {
  const scope = getActiveScope();
  if (!scope || scope === 'local') return;
  await copyLocalTablesToScope(scope);
  copyLocalStorageToScope(scope);
  await queueAllCurrentScopeData();
}
