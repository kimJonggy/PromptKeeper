import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { db } from '../src/db/index.js';
import * as repositoryModule from '../src/db/repository.js';
import { outboxService } from '../src/db/outboxService.js';

const appMock = vi.hoisted(() => ({ current: null }));
vi.mock('../src/context/AppContext.jsx', () => ({
  useApp: () => appMock.current
}));

import ImportExportModal from '../src/components/ImportExportModal.jsx';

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

describe('Audit fix — full vault import persists locally', () => {
  beforeEach(async () => {
    localStorage.clear();
    await clearDb();
  });

  it('saves imported prompts, repositories, and bookmarks to IndexedDB and outbox', async () => {
    const result = await repositoryModule.persistVaultImport({
      prompts: [{ id: 'p-import', title: 'Imported Prompt', body: 'Body', category: 'General' }],
      repositories: [{ id: 'r-import', fullName: 'owner/repo', owner: 'owner', name: 'repo' }],
      bookmarks: [{ id: 'b-import', url: 'https://example.com', title: 'Example', status: 'inbox' }]
    });

    expect(await db.prompts.count()).toBe(1);
    expect(await db.repositories.count()).toBe(1);
    expect(await db.bookmarks.count()).toBe(1);
    expect(result.prompts).toHaveLength(1);
    expect(result.repositories).toHaveLength(1);
    expect(result.bookmarks).toHaveLength(1);
    expect(await outboxService.getOutboxCount()).toBeGreaterThanOrEqual(3);
  });

  it('persists a full vault pasted into the import modal', async () => {
    const setPrompts = vi.fn();
    const setRepositories = vi.fn();
    const setBookmarks = vi.fn();
    appMock.current = {
      prompts: [],
      repositories: [],
      bookmarks: [],
      setPrompts,
      setRepositories,
      setBookmarks,
      categories: ['All', 'General'],
      categoryColors: {},
      modelColors: {},
      importPrompts: vi.fn(),
      setShowIO: vi.fn(),
      setCategories: vi.fn(),
      setCategoryColors: vi.fn(),
      setModelColors: vi.fn(),
      storageDriver: 'indexeddb',
      toggleStorageDriver: vi.fn(),
      isMigrating: false,
      runMigration: vi.fn(),
      resetVault: vi.fn(),
      accent: 'bento',
      setAccent: vi.fn(),
      requestConfirm: vi.fn(config => config.onConfirm())
    };

    await repositoryModule.persistVaultImport({
      prompts: [{ id: 'old-prompt', title: 'Old Prompt', body: 'Old body', category: 'General' }],
      repositories: [],
      bookmarks: []
    });
    await db.syncOutbox.clear();

    const { container } = render(React.createElement(ImportExportModal));
    fireEvent.click(screen.getByText('Import'));

    const payload = {
      version: '2.0',
      prompts: [{ id: 'p-vault', title: 'Vault Prompt', body: 'Vault body', category: 'General' }],
      repositories: [{ id: 'r-vault', fullName: 'vault/repo', owner: 'vault', name: 'repo' }],
      bookmarks: [{ id: 'b-vault', url: 'https://vault.example.com', title: 'Vault Bookmark', status: 'inbox' }]
    };
    const textarea = container.querySelector('textarea');
    fireEvent.change(textarea, { target: { value: JSON.stringify(payload) } });
    fireEvent.click(screen.getByRole('button', { name: /Import Data/i }));

    await waitFor(async () => {
      const rows = await repositoryModule.promptRepository.getAll();
      expect(rows).toHaveLength(1);
      expect(rows[0].title).toBe('Vault Prompt');
    });
    expect(await db.repositories.count()).toBe(1);
    expect(await db.bookmarks.count()).toBe(1);
    expect(setPrompts).toHaveBeenCalled();
  });
});
