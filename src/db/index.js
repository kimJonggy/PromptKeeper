import Dexie from 'dexie';
import { getActiveScope, dbNameForScope } from '../utils/scope.js';

export const DB_VERSION = 2;

const SCHEMA_V1 = {
  resources: 'id, type, title, fav, createdAt, updatedAt, isDeleted, syncStatus',
  prompts: 'resourceId, legacyId, category, model, *tags, uses, currentVersion, linkedPromptId',
  repositories: 'resourceId, githubId, owner, name, fullName, canonicalUrl, status, *topics, *tags',
  collections: 'id, name, position',
  resourceCollections: '[resourceId+collectionId], resourceId, collectionId',
  promptVersions: 'id, promptId, versionNumber, createdAt',
  syncOutbox: 'opId, entity, entityId, status, clientTimestamp'
};

const SCHEMA_V2 = {
  bookmarks: 'resourceId, url, domain, status, category, *tags'
};

/**
 * Opens an IndexedDB database for a given data scope ('local' or a user id).
 * Local keeps the legacy database name so existing data is preserved.
 */
export function openScopeDb(scope = getActiveScope()) {
  const instance = new Dexie(dbNameForScope(scope));
  instance.version(1).stores(SCHEMA_V1);
  instance.version(2).stores(SCHEMA_V2);
  return instance;
}

/**
 * PromptKeeper 2.0 IndexedDB Schema Definition via Dexie.js v4.
 * Models resources (prompts, repositories, and bookmarks) as first-class citizens
 * alongside many-to-many collections, version history, and offline sync outbox.
 */
export const DB_NAME = dbNameForScope(getActiveScope());
export const db = openScopeDb(getActiveScope());

/**
 * Checks whether IndexedDB is available and supported in current runtime environment.
 * @returns {boolean}
 */
export function isIndexedDBSupported() {
  try {
    return typeof indexedDB !== 'undefined' && indexedDB !== null;
  } catch {
    return false;
  }
}
