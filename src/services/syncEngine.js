import { supabase, isSupabaseConfigured, getCurrentUser } from './supabaseClient.js';
import { outboxService } from '../db/outboxService.js';
import { promptRepository, repositoryRepository, bookmarkRepository } from '../db/repository.js';
import { db } from '../db/index.js';
import { generateUUID, ensureUUID } from '../utils/uuid.js';

export const LAST_PULLED_KEY = 'pk_last_pulled_at';

class SyncEngine {
  constructor() {
    this.status = 'idle'; // 'idle' | 'syncing' | 'offline' | 'error' | 'synced'
    this.lastSyncedAt = null;
    this.listeners = new Set();
    this.syncIntervalId = null;
    this.retryDelay = 1000; // ms
    this.maxRetryDelay = 60000;
    this.isSyncing = false;

    // Listen to online / offline events
    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => {
        this.notifyStatus('idle');
        this.syncNow().catch(console.warn);
      });
      window.addEventListener('offline', () => {
        this.notifyStatus('offline');
      });
    }

    // Mobile WebView / browser resume: sync immediately when app becomes visible.
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          this.syncNow().catch(console.warn);
        }
      });
    }
  }

  /**
   * Subscribe to sync status changes.
   * @param {Function} listener
   * @returns {Function} unsubscribe function
   */
  subscribe(listener) {
    this.listeners.add(listener);
    listener(this.getState());
    return () => this.listeners.delete(listener);
  }

  /**
   * Returns current sync state snapshot.
   */
  getState() {
    return {
      status: this.status,
      lastSyncedAt: this.lastSyncedAt,
      isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true
    };
  }

  notifyStatus(status) {
    this.status = status;
    const state = this.getState();
    this.listeners.forEach(fn => {
      try { fn(state); } catch (e) { console.warn(e); }
    });
  }

  /**
   * Starts periodic sync background worker.
   * @param {number} [intervalMs=30000]
   */
  start(intervalMs = 30000) {
    if (this.syncIntervalId) clearInterval(this.syncIntervalId);
    this.syncIntervalId = setInterval(() => {
      this.syncNow().catch(console.warn);
    }, intervalMs);
    // Initial sync
    this.syncNow().catch(console.warn);
  }

  /**
   * Stops periodic sync background worker.
   */
  stop() {
    if (this.syncIntervalId) {
      clearInterval(this.syncIntervalId);
      this.syncIntervalId = null;
    }
  }

  /**
   * Triggers an immediate bidirectional sync cycle.
   * @returns {Promise<{ pushed: number, pulled: number, error?: string }>}
   */
  async syncNow() {
    if (this.isSyncing) return { pushed: 0, pulled: 0 };
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      this.notifyStatus('offline');
      return { pushed: 0, pulled: 0 };
    }
    if (!isSupabaseConfigured() || !supabase) {
      this.notifyStatus('idle');
      return { pushed: 0, pulled: 0 };
    }

    // Lock before any await so two sync triggers cannot overlap.
    this.isSyncing = true;

    let pushed = 0;
    let pulled = 0;

    try {
      const user = await getCurrentUser();
      if (!user) {
        this.notifyStatus('idle');
        return { pushed: 0, pulled: 0 };
      }

      this.notifyStatus('syncing');

      try {
        // 1. Push Phase: Process pending mutations in outbox
        const pushedResult = await this.pushOutboxMutations(user);
        pushed = pushedResult.count;
        const pushedIds = pushedResult.pushedIds;

        // 2. Pull Phase: Fetch remote changes since last pull (skipping our own freshly pushed items)
        pulled = await this.pullRemoteChanges(user, pushedIds);

        this.lastSyncedAt = Date.now();
        this.retryDelay = 1000; // Reset backoff on success

        if (pushedResult.failed > 0) {
          this.notifyStatus('error');
          return {
            pushed,
            pulled,
            error: `${pushedResult.failed} change${pushedResult.failed === 1 ? '' : 's'} failed to upload`
          };
        }

        this.notifyStatus('synced');
        return { pushed, pulled };
      } catch (err) {
        console.warn('Sync cycle encounter:', err);
        this.notifyStatus('error');
        // Exponential backoff
        this.retryDelay = Math.min(this.retryDelay * 2, this.maxRetryDelay);
        return { pushed, pulled, error: err.message || String(err) };
      }
    } finally {
      this.isSyncing = false;
    }
  }

  /**
   * Pushes queued mutations from local outbox to Supabase.
   * @param {Object} user
   * @returns {Promise<{ count: number, failed: number, pushedIds: Set<string> }>}
   */
  async pushOutboxMutations(user) {
    const pending = await outboxService.getPendingMutations();
    let count = 0;
    let failed = 0;
    const pushedIds = new Set();

    for (const item of pending) {
      // Never push one account's pending edit into another account.
      if (item.userId && item.userId !== user.id) {
        continue;
      }

      await outboxService.markMutationProcessing(item.opId);

      try {
        if (item.entity === 'prompt') {
          await this.pushPromptMutation(item, user);
          pushedIds.add(ensureUUID(item.entityId));
        } else if (item.entity === 'repo') {
          await this.pushRepoMutation(item, user);
          pushedIds.add(ensureUUID(item.entityId));
        } else if (item.entity === 'bookmark') {
          await this.pushBookmarkMutation(item, user);
          pushedIds.add(ensureUUID(item.entityId));
        } else if (item.entity === 'collection') {
          await this.pushCollectionMutation(item, user);
          pushedIds.add(item.entityId);
        } else if (item.entity === 'link') {
          await this.pushLinkMutation(item, user);
        } else {
          throw new Error(`Unknown outbox entity: ${item.entity}`);
        }

        await outboxService.markMutationCompleted(item.opId);
        count++;
      } catch (err) {
        failed++;
        await outboxService.markMutationFailed(item.opId, err.message || String(err));
        console.warn(`Failed syncing mutation ${item.opId}:`, err);
      }
    }

    return { count, pushedIds, failed };
  }

  async pushPromptMutation(item, user) {
    const resourceId = ensureUUID(item.entityId);

    if (item.operation === 'DELETE') {
      const { error } = await supabase
        .from('resources')
        .update({ is_deleted: true })
        .match({ id: resourceId, user_id: user.id });
      if (error) throw error;
      return;
    }

    const p = item.payload;
    if (!p) return;

    const updatedIso = new Date(Number(p.updatedAt) || Date.now()).toISOString();
    const createdIso = new Date(Number(p.created) || Date.now()).toISOString();

    const { error: resErr } = await supabase.from('resources').upsert({
      id: resourceId,
      user_id: user.id,
      type: 'prompt',
      title: p.title || 'Untitled Prompt',
      fav: Boolean(p.fav),
      is_deleted: false,
      sync_status: 'synced',
      created_at: createdIso,
      updated_at: updatedIso
    });
    if (resErr) throw resErr;

    const linkedPromptId = p.linkedPromptId ? ensureUUID(p.linkedPromptId) : null;

    const { error: promptErr } = await supabase.from('prompts').upsert({
      resource_id: resourceId,
      user_id: user.id,
      legacy_id: p.legacyId ? String(p.legacyId) : (p.id ? String(p.id) : String(resourceId)),
      category: p.category || 'General',
      model: p.model || 'Universal',
      tags: Array.isArray(p.tags) ? p.tags : [],
      uses: Number(p.uses) || 0,
      current_version: p.currentVersion || 1,
      body: p.body || '',
      notes: p.notes || '',
      thumbnail: p.thumbnail || null,
      images: Array.isArray(p.images) ? p.images : [],
      presets: Array.isArray(p.presets) ? p.presets : [],
      variable_config: p.variableConfig ?? null,
      linked_prompt_id: linkedPromptId,
      linked_repo_ids: Array.isArray(p.linkedRepoIds) ? p.linkedRepoIds : [],
      history: Array.isArray(p.history) ? p.history : [],
      is_pinned: Boolean(p.isPinned),
      status: p.status || null,
      color: p.color || ''
    });
    if (promptErr) throw promptErr;

    const localVersions = await db.promptVersions.where('promptId').equals(resourceId).toArray();
    if (localVersions.length > 0) {
      const { error: verErr } = await supabase.from('prompt_versions').upsert(
        localVersions.map(v => ({
          id: ensureUUID(v.id),
          prompt_id: resourceId,
          user_id: user.id,
          version_number: v.versionNumber || 1,
          title: v.title || p.title || 'Untitled Prompt',
          body: v.body || '',
          notes: v.notes || '',
          commit_message: v.commitMessage || v.notes || '',
          created_at: new Date(v.createdAt || Date.now()).toISOString()
        }))
      );
      if (verErr) throw verErr;
    }
  }

  async pushRepoMutation(item, user) {
    const resourceId = ensureUUID(item.entityId);

    if (item.operation === 'DELETE') {
      const { error } = await supabase
        .from('resources')
        .update({ is_deleted: true })
        .match({ id: resourceId, user_id: user.id });
      if (error) throw error;
      return;
    }

    const r = item.payload;
    if (!r) return;

    const updatedIso = new Date(Number(r.updatedAt) || Date.now()).toISOString();
    const createdIso = new Date(Number(r.savedAt) || Date.now()).toISOString();

    const { error: resErr } = await supabase.from('resources').upsert({
      id: resourceId,
      user_id: user.id,
      type: 'repo',
      title: r.fullName || r.name || 'Untitled Repository',
      fav: Boolean(r.isFavorite),
      is_deleted: false,
      sync_status: 'synced',
      created_at: createdIso,
      updated_at: updatedIso
    });
    if (resErr) throw resErr;

    const { error: repoErr } = await supabase.from('repositories').upsert({
      resource_id: resourceId,
      user_id: user.id,
      github_id: r.githubId || null,
      owner: r.owner || '',
      name: r.name || '',
      full_name: r.fullName || '',
      canonical_url: r.canonicalUrl || '',
      description: r.description || '',
      primary_language: r.primaryLanguage || 'Unknown',
      topics: Array.isArray(r.topics) ? r.topics : [],
      stars: Number(r.stars) || 0,
      forks: Number(r.forks) || 0,
      open_issues: Number(r.openIssues) || 0,
      license: r.license || null,
      pushed_at: r.pushedAt || null,
      last_synced_at: r.lastSyncedAt ? new Date(Number(r.lastSyncedAt)).toISOString() : null,
      status: r.status || 'inbox',
      personal_notes: r.personalNotes || '',
      tags: Array.isArray(r.tags) ? r.tags : [],
      is_pinned: Boolean(r.isPinned),
      default_branch: r.defaultBranch || 'main',
      color: r.color || '',
      sub_category: r.subCategory || '',
      category: r.category || '',
      custom_title: r.customTitle || '',
      latest_release: r.latestRelease || ''
    });
    if (repoErr) throw repoErr;
  }

  async pushBookmarkMutation(item, user) {
    const resourceId = ensureUUID(item.entityId);

    if (item.operation === 'DELETE') {
      const { error } = await supabase
        .from('resources')
        .update({ is_deleted: true })
        .match({ id: resourceId, user_id: user.id });
      if (error) throw error;
      return;
    }

    const b = item.payload;
    if (!b) return;

    const updatedIso = new Date(Number(b.updatedAt) || Date.now()).toISOString();
    const createdIso = new Date(Number(b.createdAt) || Date.now()).toISOString();

    const { error: resErr } = await supabase.from('resources').upsert({
      id: resourceId,
      user_id: user.id,
      type: 'bookmark',
      title: b.title || b.url || 'Untitled Bookmark',
      fav: Boolean(b.isFavorite),
      is_deleted: false,
      sync_status: 'synced',
      created_at: createdIso,
      updated_at: updatedIso
    });
    if (resErr) throw resErr;

    const { error: bmErr } = await supabase.from('bookmarks').upsert({
      resource_id: resourceId,
      user_id: user.id,
      url: b.url || '',
      title: b.title || '',
      domain: b.domain || '',
      description: b.description || '',
      personal_notes: b.personalNotes || b.notes || '',
      category: b.category || 'General',
      tags: Array.isArray(b.tags) ? b.tags : [],
      status: b.status || 'inbox',
      is_pinned: Boolean(b.isPinned),
      color: b.color || '',
      sub_category: b.subCategory || '',
      linked_prompt_ids: Array.isArray(b.linkedPromptIds) ? b.linkedPromptIds : [],
      linked_repo_ids: Array.isArray(b.linkedRepoIds) ? b.linkedRepoIds : []
    });
    if (bmErr) throw bmErr;
  }

  async pushCollectionMutation(item, user) {
    if (item.operation === 'DELETE') {
      const { error } = await supabase
        .from('collections')
        .update({ is_deleted: true })
        .match({ id: item.entityId, user_id: user.id });
      if (error) throw error;
      return;
    }

    const c = item.payload;
    if (!c) return;

    const { error: colErr } = await supabase.from('collections').upsert({
      id: item.entityId,
      user_id: user.id,
      name: c.name || item.entityId,
      color: c.color || '#6366f1',
      icon: c.icon || 'folder',
      position: typeof c.position === 'number' ? c.position : 0,
      is_deleted: false,
      updated_at: new Date(Number(c.updatedAt) || Date.now()).toISOString()
    });
    if (colErr) throw colErr;
  }

  async pushLinkMutation(item, user) {
    const { resourceId, collectionId } = item.payload || {};
    if (!resourceId || !collectionId) return;
    const rid = ensureUUID(resourceId);

    if (item.operation === 'DELETE') {
      const { error } = await supabase
        .from('resource_collections')
        .update({ is_deleted: true })
        .match({ resource_id: rid, collection_id: String(collectionId), user_id: user.id });
      if (error) throw error;
      return;
    }

    const { error } = await supabase.from('resource_collections').upsert({
      resource_id: rid,
      collection_id: String(collectionId),
      user_id: user.id,
      is_deleted: false
    });
    if (error) throw error;
  }

  /**
   * Pulls recent changes from Supabase down to local IndexedDB.
   * Handles non-destructive conflict resolution and tombstones.
   *
   * @param {Object} user
   * @param {Set<string>} [pushedIds=new Set()] Entity IDs pushed in current cycle
   * @returns {Promise<number>} count of pulled items
   */
  async pullRemoteChanges(user, pushedIds = new Set()) {
    const lastPulledKey = `${LAST_PULLED_KEY}:${user.id}`;
    const lastPulled = localStorage.getItem(lastPulledKey) || '1970-01-01T00:00:00Z';
    let cursor = lastPulled;
    let pulledCount = 0;

    // Oldest first so a failed row can stop the cursor safely.
    const { data: remoteResources, error } = await supabase
      .from('resources')
      .select('id, type, title, fav, is_deleted, created_at, updated_at')
      .eq('user_id', user.id)
      .gt('updated_at', lastPulled)
      .order('updated_at', { ascending: true });

    if (error) throw error;

    const pendingMutations = await outboxService.getPendingMutations();
    const pendingEntityIds = new Set(pendingMutations.map(m => m.entityId));

    let pullError = null;

    for (const r of remoteResources || []) {
      if (pushedIds.has(r.id)) {
        cursor = r.updated_at;
        continue;
      }

      const hasConflict = pendingEntityIds.has(r.id);

      try {
        if (r.is_deleted) {
          if (!hasConflict) {
            if (r.type === 'prompt') await promptRepository.delete(r.id, { skipOutbox: true });
            else if (r.type === 'repo') await repositoryRepository.delete(r.id, { skipOutbox: true });
            else if (r.type === 'bookmark') await bookmarkRepository.delete(r.id, { skipOutbox: true });
            pulledCount++;
          }
          cursor = r.updated_at;
          continue;
        }

        if (r.type === 'prompt') {
          const { data: pData, error: pErr } = await supabase
            .from('prompts')
            .select('*')
            .eq('resource_id', r.id)
            .maybeSingle();
          if (pErr) throw pErr;
          if (!pData) {
            cursor = r.updated_at;
            continue;
          }

          if (hasConflict) {
            await promptRepository.save({
              id: generateUUID(),
              title: `${r.title} (Cloud Sync Conflict)`,
              body: pData.body,
              category: pData.category,
              model: pData.model,
              tags: [...(pData.tags || []), 'sync-conflict'],
              fav: false,
              notes: `Auto-preserved conflicting version downloaded at ${new Date().toLocaleString()}.\n\nOriginal notes:\n${pData.notes || ''}`,
              presets: pData.presets || [],
              variableConfig: pData.variable_config || null,
              history: pData.history || [],
              isPinned: Boolean(pData.is_pinned),
              status: pData.status || null,
              color: pData.color || ''
            }, { skipOutbox: true });
            pulledCount++;
          } else {
            await promptRepository.save({
              id: r.id,
              legacyId: pData.legacy_id,
              title: r.title,
              body: pData.body,
              category: pData.category,
              model: pData.model,
              tags: pData.tags || [],
              fav: r.fav,
              uses: pData.uses || 0,
              notes: pData.notes || '',
              thumbnail: pData.thumbnail,
              images: pData.images || [],
              presets: pData.presets || [],
              variableConfig: pData.variable_config || null,
              linkedPromptId: pData.linked_prompt_id,
              linkedRepoIds: pData.linked_repo_ids || [],
              history: pData.history || [],
              currentVersion: pData.current_version || 1,
              isPinned: Boolean(pData.is_pinned),
              status: pData.status || null,
              color: pData.color || '',
              created: r.created_at ? new Date(r.created_at).getTime() : undefined
            }, { skipOutbox: true });

            const { data: vData, error: vErr } = await supabase
              .from('prompt_versions')
              .select('*')
              .eq('prompt_id', r.id);
            if (vErr) throw vErr;
            if (Array.isArray(vData) && vData.length > 0) {
              await db.promptVersions.bulkPut(vData.map(v => ({
                id: ensureUUID(v.id),
                promptId: r.id,
                versionNumber: v.version_number || 1,
                title: v.title || r.title || '',
                body: v.body || '',
                notes: v.notes || '',
                createdAt: v.created_at ? new Date(v.created_at).getTime() : Date.now(),
                commitMessage: v.commit_message || ''
              })));
            }
            pulledCount++;
          }
          cursor = r.updated_at;
        } else if (r.type === 'repo') {
          const { data: repoData, error: repoErr } = await supabase
            .from('repositories')
            .select('*')
            .eq('resource_id', r.id)
            .maybeSingle();
          if (repoErr) throw repoErr;
          if (!repoData) {
            cursor = r.updated_at;
            continue;
          }

          if (hasConflict) {
            await repositoryRepository.save({
              id: generateUUID(),
              githubId: repoData.github_id,
              owner: repoData.owner,
              name: repoData.name,
              fullName: `${repoData.full_name || r.title} (Cloud Sync Conflict)`,
              canonicalUrl: repoData.canonical_url,
              description: repoData.description,
              primaryLanguage: repoData.primary_language,
              topics: repoData.topics || [],
              stars: repoData.stars || 0,
              forks: repoData.forks || 0,
              openIssues: repoData.open_issues || 0,
              license: repoData.license,
              pushedAt: repoData.pushed_at,
              savedAt: Date.now(),
              lastSyncedAt: Date.now(),
              status: repoData.status,
              personalNotes: `Auto-preserved conflicting version downloaded at ${new Date().toLocaleString()}.\n\nOriginal notes:\n${repoData.personal_notes || ''}`,
              tags: [...(repoData.tags || []), 'sync-conflict'],
              isFavorite: Boolean(r.fav),
              isPinned: Boolean(repoData.is_pinned),
              defaultBranch: repoData.default_branch,
              color: repoData.color || '',
              subCategory: repoData.sub_category || '',
              category: repoData.category || '',
              customTitle: repoData.custom_title || '',
              latestRelease: repoData.latest_release || ''
            }, { skipOutbox: true });
            pulledCount++;
          } else {
            await repositoryRepository.save({
              id: r.id,
              githubId: repoData.github_id,
              owner: repoData.owner,
              name: repoData.name,
              fullName: repoData.full_name,
              canonicalUrl: repoData.canonical_url,
              description: repoData.description,
              primaryLanguage: repoData.primary_language,
              topics: repoData.topics || [],
              stars: repoData.stars || 0,
              forks: repoData.forks || 0,
              openIssues: repoData.open_issues || 0,
              license: repoData.license,
              pushedAt: repoData.pushed_at,
              savedAt: r.created_at ? new Date(r.created_at).getTime() : undefined,
              lastSyncedAt: repoData.last_synced_at ? new Date(repoData.last_synced_at).getTime() : undefined,
              status: repoData.status,
              personalNotes: repoData.personal_notes,
              tags: repoData.tags || [],
              isFavorite: Boolean(r.fav),
              isPinned: Boolean(repoData.is_pinned),
              defaultBranch: repoData.default_branch,
              color: repoData.color || '',
              subCategory: repoData.sub_category || '',
              category: repoData.category || '',
              customTitle: repoData.custom_title || '',
              latestRelease: repoData.latest_release || ''
            }, { skipOutbox: true });
            pulledCount++;
          }
          cursor = r.updated_at;
        } else if (r.type === 'bookmark') {
          const { data: bData, error: bErr } = await supabase
            .from('bookmarks')
            .select('*')
            .eq('resource_id', r.id)
            .maybeSingle();
          if (bErr) throw bErr;
          if (!bData) {
            cursor = r.updated_at;
            continue;
          }

          if (hasConflict) {
            await bookmarkRepository.save({
              id: generateUUID(),
              url: bData.url,
              title: `${r.title || bData.title} (Cloud Sync Conflict)`,
              domain: bData.domain,
              description: bData.description,
              personalNotes: `Auto-preserved conflicting version downloaded at ${new Date().toLocaleString()}.\n\nOriginal notes:\n${bData.personal_notes || ''}`,
              category: bData.category,
              tags: [...(bData.tags || []), 'sync-conflict'],
              status: bData.status,
              isPinned: Boolean(bData.is_pinned),
              isFavorite: false,
              color: bData.color || '',
              subCategory: bData.sub_category || '',
              createdAt: Date.now(),
              updatedAt: Date.now(),
              linkedPromptIds: bData.linked_prompt_ids || [],
              linkedRepoIds: bData.linked_repo_ids || []
            }, { skipOutbox: true });
            pulledCount++;
          } else {
            await bookmarkRepository.save({
              id: r.id,
              url: bData.url,
              title: r.title || bData.title,
              domain: bData.domain,
              description: bData.description || '',
              personalNotes: bData.personal_notes || '',
              category: bData.category || 'General',
              tags: bData.tags || [],
              status: bData.status || 'inbox',
              isPinned: Boolean(bData.is_pinned),
              isFavorite: Boolean(r.fav),
              color: bData.color || '',
              subCategory: bData.sub_category || '',
              createdAt: r.created_at ? new Date(r.created_at).getTime() : undefined,
              updatedAt: r.updated_at ? new Date(r.updated_at).getTime() : Date.now(),
              linkedPromptIds: bData.linked_prompt_ids || [],
              linkedRepoIds: bData.linked_repo_ids || []
            }, { skipOutbox: true });
            pulledCount++;
          }
          cursor = r.updated_at;
        } else {
          cursor = r.updated_at;
        }
      } catch (err) {
        console.warn(`Failed pulling resource ${r.id}:`, err);
        pullError = err;
        break;
      }
    }

    if (cursor !== lastPulled) {
      localStorage.setItem(lastPulledKey, cursor);
    }

    await this.pullCollectionsAndLinks(user, pendingMutations);

    if (pullError) throw pullError;
    return pulledCount;
  }

  /**
   * Collections and links are small, so pull the full set each cycle.
   * Local rows with pending outbox edits are kept until their push succeeds.
   */
  async pullCollectionsAndLinks(user, pendingMutations) {
    const pendingCollectionIds = new Set();
    const pendingResourceIds = new Set();

    for (const m of pendingMutations) {
      if (m.entity === 'collection') pendingCollectionIds.add(m.entityId);
      else if (m.entity === 'prompt' || m.entity === 'repo' || m.entity === 'bookmark') pendingResourceIds.add(m.entityId);
      else if (m.entity === 'link') {
        if (m.payload?.resourceId) pendingResourceIds.add(m.payload.resourceId);
        if (m.payload?.collectionId) pendingCollectionIds.add(m.payload.collectionId);
      }
    }

    const { data: cols, error: colErr } = await supabase
      .from('collections')
      .select('*')
      .eq('user_id', user.id);
    if (colErr) throw colErr;

    for (const c of cols || []) {
      if (pendingCollectionIds.has(c.id)) continue;
      if (c.is_deleted) {
        await db.collections.delete(c.id);
        await db.resourceCollections.where('collectionId').equals(c.id).delete();
        continue;
      }
      const existing = await db.collections.get(c.id);
      await db.collections.put({
        id: c.id,
        name: c.name,
        color: c.color || '#6366f1',
        icon: c.icon || 'folder',
        position: typeof c.position === 'number' ? c.position : 0,
        createdAt: existing?.createdAt || Date.now(),
        updatedAt: c.updated_at ? new Date(c.updated_at).getTime() : Date.now()
      });
    }

    const { data: links, error: linkErr } = await supabase
      .from('resource_collections')
      .select('resource_id, collection_id, is_deleted')
      .eq('user_id', user.id);
    if (linkErr) throw linkErr;

    for (const l of links || []) {
      if (pendingResourceIds.has(l.resource_id) || pendingCollectionIds.has(l.collection_id)) continue;
      if (l.is_deleted) {
        await db.resourceCollections.delete([l.resource_id, l.collection_id]);
      } else {
        await db.resourceCollections.put({
          resourceId: l.resource_id,
          collectionId: l.collection_id,
          addedAt: Date.now()
        });
      }
    }
  }
}

export const syncEngine = new SyncEngine();
