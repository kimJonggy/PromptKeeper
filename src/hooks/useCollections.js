import { useCallback, useEffect, useMemo } from 'react';
import { useLocalStorage } from '../hooks.js';
import { DEFAULT_CAT_COLORS } from '../data.js';
import {
  collectionRepository,
  promptRepository,
  repositoryRepository,
  bookmarkRepository,
  collectionIdFromName
} from '../db/repository.js';
import { isIndexedDBSupported } from '../db/index.js';
import { syncEngine } from '../services/syncEngine.js';
import { getScopedItem, setScopedItem } from '../utils/scope.js';

export function useCollections({
  toast,
  prompts = [],
  setPrompts,
  repositories = [],
  setRepositories,
  bookmarks = [],
  setBookmarks,
  activeCollection = 'All',
  setActiveCollection
}) {
  const [categories, setCategories] = useLocalStorage('pk_categories', [
    'All', 'Coding', 'Creative', 'Business', 'System', 'Research', 'Personal'
  ]);
  const [categoryColors, setCategoryColors] = useLocalStorage('pk_cat_colors', DEFAULT_CAT_COLORS);

  const persistCollection = useCallback((name, color, position, createdAt) => {
    if (!isIndexedDBSupported() || !name || name === 'All') return;
    collectionRepository.save({
      id: collectionIdFromName(name),
      name,
      color: color || DEFAULT_CAT_COLORS['All'],
      position: typeof position === 'number' ? position : 0,
      createdAt
    }).catch(err => console.warn('Failed saving collection to IndexedDB:', err));
  }, []);

  const updateCollectionColor = useCallback((name, color) => {
    if (!name || !color) return;
    setCategoryColors(prev => ({ ...prev, [name]: color }));
    persistCollection(name, color, categories.indexOf(name));
  }, [setCategoryColors, persistCollection, categories]);

  // Hydrate collections from IndexedDB and refresh after a cloud pull.
  const loadCollections = useCallback(async () => {
    if (!isIndexedDBSupported()) return;
    try {
      const dbCols = await collectionRepository.getAll();
      const names = (Array.isArray(dbCols) ? dbCols : []).map(c => c.name).filter(Boolean);

      let knownNames = [];
      try {
        const rawKnown = getScopedItem('pk_collection_names');
        if (rawKnown) {
          const parsed = JSON.parse(rawKnown);
          if (Array.isArray(parsed)) knownNames = parsed;
        }
      } catch {
        knownNames = [];
      }

      const removedNames = knownNames.filter(n => !names.includes(n));

      setCategories(prev => {
        const next = ['All', ...prev.filter(c => c !== 'All' && !removedNames.includes(c))];
        names.forEach(n => { if (!next.includes(n)) next.push(n); });
        return next;
      });

      setCategoryColors(prev => {
        const next = { ...prev };
        removedNames.forEach(n => { delete next[n]; });
        (dbCols || []).forEach(c => { if (c.name && c.color) next[c.name] = c.color; });
        return next;
      });

      setScopedItem('pk_collection_names', JSON.stringify(names));
    } catch (err) {
      console.warn('Failed to hydrate collections from IndexedDB:', err);
    }
  }, [setCategories, setCategoryColors]);

  useEffect(() => {
    loadCollections();
    const unsub = syncEngine.subscribe(state => {
      if (state.status === 'synced') loadCollections();
    });
    return unsub;
  }, [loadCollections]);

  /**
   * Adds a new collection.
   */
  const addCollection = useCallback((name, color) => {
    if (!name || typeof name !== 'string') return;
    const clean = name.trim();
    if (!clean || categories.includes(clean)) return;

    const chosenColor = color || DEFAULT_CAT_COLORS['All'] || 'linear-gradient(135deg, #f0a532, #d97706)';
    setCategories(prev => [...prev, clean]);
    setCategoryColors(prev => ({
      ...prev,
      [clean]: chosenColor
    }));
    persistCollection(clean, chosenColor, categories.filter(c => c !== 'All').length);
    if (toast) toast(`Collection "${clean}" created`, 'violet');
  }, [categories, setCategories, setCategoryColors, toast, persistCollection]);

  /**
   * Renames a collection across categories, categoryColors, prompts, repositories, and bookmarks.
   */
  const renameCollection = useCallback((oldName, newName) => {
    if (!newName || typeof newName !== 'string') return;
    const clean = newName.trim();
    if (!clean || categories.includes(clean) || oldName === 'All') return;

    // Update categories list
    setCategories(prev => prev.map(c => c === oldName ? clean : c));

    // Update colors map
    setCategoryColors(prev => {
      const next = { ...prev, [clean]: prev[oldName] || DEFAULT_CAT_COLORS['All'] };
      delete next[oldName];
      return next;
    });

    // Update prompts (both legacy category field and collections array)
    if (setPrompts) {
      setPrompts(prev => prev.map(p => {
        let updatedCategory = p.category;
        if (p.category === oldName) updatedCategory = clean;

        const currentCollections = Array.isArray(p.collections) ? p.collections : (p.category ? [p.category] : []);
        const updatedCollections = currentCollections.map(c => c === oldName ? clean : c);

        return {
          ...p,
          category: updatedCategory,
          collections: updatedCollections
        };
      }));
    }

    // Update repositories collections array
    if (setRepositories) {
      setRepositories(prev => prev.map(r => {
        const currentCollections = Array.isArray(r.collections) ? r.collections : [];
        if (!currentCollections.includes(oldName)) return r;
        return {
          ...r,
          collections: currentCollections.map(c => c === oldName ? clean : c)
        };
      }));
    }

    // Update bookmarks category and collections array
    if (setBookmarks) {
      setBookmarks(prev => prev.map(b => {
        let updatedCategory = b.category;
        if (b.category === oldName) updatedCategory = clean;
        const currentCollections = Array.isArray(b.collections) ? b.collections : [];
        const updatedCollections = currentCollections.map(c => c === oldName ? clean : c);
        return {
          ...b,
          category: updatedCategory,
          collections: updatedCollections
        };
      }));
    }

    if (activeCollection === oldName && setActiveCollection) {
      setActiveCollection(clean);
    }

    if (isIndexedDBSupported()) {
      const oldId = collectionIdFromName(oldName);
      const newId = collectionIdFromName(clean);
      const color = categoryColors[oldName] || DEFAULT_CAT_COLORS['All'];
      const position = categories.indexOf(oldName);
      collectionRepository.delete(oldId).catch(err => console.warn('Failed deleting old collection:', err));
      persistCollection(clean, color, position);

      const migrateLinks = async (list, repo) => {
        for (const item of list || []) {
          const colls = Array.isArray(item.collections) ? item.collections : (item.category ? [item.category] : []);
          if (!colls.includes(oldName) && item.category !== oldName) continue;
          const updated = {
            ...item,
            collections: colls.map(c => c === oldName ? clean : c),
            ...(item.category === oldName ? { category: clean } : {})
          };
          await collectionRepository.unlink(item.id, oldId).catch(() => {});
          await collectionRepository.link(item.id, newId).catch(() => {});
          await repo.save(updated).catch(() => {});
        }
      };
      migrateLinks(prompts, promptRepository);
      migrateLinks(repositories, repositoryRepository);
      migrateLinks(bookmarks, bookmarkRepository);
    }

    if (toast) toast(`Collection renamed to "${clean}"`, 'violet');
  }, [categories, categoryColors, activeCollection, setCategories, setCategoryColors, setPrompts, setRepositories, setBookmarks, setActiveCollection, toast, persistCollection, prompts, repositories, bookmarks]);

  /**
   * Deletes a collection and safely removes it from prompts, repositories, and bookmarks.
   */
  const deleteCollection = useCallback((name) => {
    if (name === 'All') return;

    setCategories(prev => prev.filter(c => c !== name));

    // Clean from prompts
    if (setPrompts) {
      setPrompts(prev => prev.map(p => {
        let updatedCategory = p.category;
        if (p.category === name) updatedCategory = 'All';

        const currentCollections = Array.isArray(p.collections) ? p.collections : [];
        const updatedCollections = currentCollections.filter(c => c !== name);

        return {
          ...p,
          category: updatedCategory,
          collections: updatedCollections
        };
      }));
    }

    // Clean from repositories
    if (setRepositories) {
      setRepositories(prev => prev.map(r => {
        const currentCollections = Array.isArray(r.collections) ? r.collections : [];
        if (!currentCollections.includes(name)) return r;
        return {
          ...r,
          collections: currentCollections.filter(c => c !== name)
        };
      }));
    }

    // Clean from bookmarks
    if (setBookmarks) {
      setBookmarks(prev => prev.map(b => {
        let updatedCategory = b.category;
        if (b.category === name) updatedCategory = 'General';
        const currentCollections = Array.isArray(b.collections) ? b.collections : [];
        const updatedCollections = currentCollections.filter(c => c !== name);
        return {
          ...b,
          category: updatedCategory,
          collections: updatedCollections
        };
      }));
    }

    if (activeCollection === name && setActiveCollection) {
      setActiveCollection('All');
    }

    if (isIndexedDBSupported()) {
      collectionRepository.delete(collectionIdFromName(name))
        .catch(err => console.warn('Failed deleting collection:', err));

      const persistRemoved = async (list, repo, fallbackCategory) => {
        for (const item of list || []) {
          const colls = Array.isArray(item.collections) ? item.collections : (item.category ? [item.category] : []);
          if (!colls.includes(name) && item.category !== name) continue;
          const updated = {
            ...item,
            collections: colls.filter(c => c !== name)
          };
          if (item.category === name && fallbackCategory) updated.category = fallbackCategory;
          await repo.save(updated).catch(() => {});
        }
      };
      persistRemoved(prompts, promptRepository, 'All');
      persistRemoved(repositories, repositoryRepository, null);
      persistRemoved(bookmarks, bookmarkRepository, 'General');
    }

    if (toast) toast(`Collection "${name}" deleted`, 'danger');
  }, [activeCollection, setCategories, setPrompts, setRepositories, setBookmarks, setActiveCollection, toast, prompts, repositories, bookmarks]);

  /**
   * Reorders collections.
   */
  const reorderCollection = useCallback((index, direction) => {
    const newIdx = index + direction;
    if (newIdx < 0 || newIdx >= categories.length || categories[index] === 'All' || categories[newIdx] === 'All') return;
    const next = [...categories];
    [next[index], next[newIdx]] = [next[newIdx], next[index]];
    setCategories(next);
    if (isIndexedDBSupported()) {
      next.forEach((name, idx) => {
        if (name === 'All') return;
        persistCollection(name, categoryColors[name], idx);
      });
    }
  }, [categories, categoryColors, setCategories, persistCollection]);

  /**
   * Assigns a resource (prompt, repo, or bookmark) to a collection.
   */
  const assignResourceToCollection = useCallback((type, id, collectionName) => {
    if (type === 'prompt' && setPrompts) {
      setPrompts(prev => prev.map(p => {
        if (p.id !== id) return p;
        const current = Array.isArray(p.collections) ? p.collections : (p.category ? [p.category] : []);
        if (current.includes(collectionName)) return p;
        return { ...p, collections: [...current, collectionName] };
      }));
    } else if (type === 'repo' && setRepositories) {
      setRepositories(prev => prev.map(r => {
        if (r.id !== id) return r;
        const current = Array.isArray(r.collections) ? r.collections : [];
        if (current.includes(collectionName)) return r;
        return { ...r, collections: [...current, collectionName] };
      }));
    } else if (type === 'bookmark' && setBookmarks) {
      setBookmarks(prev => prev.map(b => {
        if (b.id !== id) return b;
        const current = Array.isArray(b.collections) ? b.collections : (b.category ? [b.category] : []);
        if (current.includes(collectionName)) return b;
        return { ...b, collections: [...current, collectionName] };
      }));
    }

    if (isIndexedDBSupported() && collectionName && collectionName !== 'All') {
      const cid = collectionIdFromName(collectionName);
      collectionRepository.link(id, cid).catch(err => console.warn('Failed linking collection:', err));
      if (categories.includes(collectionName)) {
        persistCollection(collectionName, categoryColors[collectionName], categories.indexOf(collectionName));
      }
    }
  }, [setPrompts, setRepositories, setBookmarks, categories, categoryColors, persistCollection]);

  /**
   * Removes a resource (prompt, repo, or bookmark) from a collection.
   */
  const removeResourceFromCollection = useCallback((type, id, collectionName) => {
    if (type === 'prompt' && setPrompts) {
      setPrompts(prev => prev.map(p => {
        if (p.id !== id) return p;
        const current = Array.isArray(p.collections) ? p.collections : (p.category ? [p.category] : []);
        return {
          ...p,
          category: p.category === collectionName ? 'All' : p.category,
          collections: current.filter(c => c !== collectionName)
        };
      }));
    } else if (type === 'repo' && setRepositories) {
      setRepositories(prev => prev.map(r => {
        if (r.id !== id) return r;
        const current = Array.isArray(r.collections) ? r.collections : [];
        return {
          ...r,
          collections: current.filter(c => c !== collectionName)
        };
      }));
    } else if (type === 'bookmark' && setBookmarks) {
      setBookmarks(prev => prev.map(b => {
        if (b.id !== id) return b;
        const current = Array.isArray(b.collections) ? b.collections : [];
        return {
          ...b,
          category: b.category === collectionName ? 'General' : b.category,
          collections: current.filter(c => c !== collectionName)
        };
      }));
    }

    if (isIndexedDBSupported() && collectionName && collectionName !== 'All') {
      collectionRepository.unlink(id, collectionIdFromName(collectionName))
        .catch(err => console.warn('Failed unlinking collection:', err));

      const saveUpdated = (list, repo, fallbackCategory) => {
        const target = (list || []).find(item => String(item.id) === String(id));
        if (!target) return;
        const current = Array.isArray(target.collections) ? target.collections : (target.category ? [target.category] : []);
        const updated = {
          ...target,
          collections: current.filter(c => c !== collectionName)
        };
        if (target.category === collectionName && fallbackCategory) updated.category = fallbackCategory;
        repo.save(updated).catch(() => {});
      };
      saveUpdated(prompts, promptRepository, 'All');
      saveUpdated(repositories, repositoryRepository, null);
      saveUpdated(bookmarks, bookmarkRepository, 'General');
    }
  }, [setPrompts, setRepositories, setBookmarks, prompts, repositories, bookmarks]);

  /**
   * Computes counts for each collection across prompts, repositories, and bookmarks.
   */
  const collectionStats = useMemo(() => {
    const stats = {
      All: { 
        prompts: prompts.length, 
        repos: repositories.length, 
        bookmarks: bookmarks.length, 
        total: prompts.length + repositories.length + bookmarks.length 
      }
    };

    categories.forEach(c => {
      if (c === 'All') return;
      stats[c] = { prompts: 0, repos: 0, bookmarks: 0, total: 0 };
    });

    prompts.forEach(p => {
      const colls = new Set();
      if (p.category && p.category !== 'All') colls.add(p.category);
      if (Array.isArray(p.collections)) {
        p.collections.forEach(c => { if (c && c !== 'All') colls.add(c); });
      }
      colls.forEach(c => {
        if (!stats[c]) stats[c] = { prompts: 0, repos: 0, bookmarks: 0, total: 0 };
        stats[c].prompts++;
        stats[c].total++;
      });
    });

    repositories.forEach(r => {
      const colls = new Set();
      if (Array.isArray(r.collections)) {
        r.collections.forEach(c => { if (c && c !== 'All') colls.add(c); });
      }
      colls.forEach(c => {
        if (!stats[c]) stats[c] = { prompts: 0, repos: 0, bookmarks: 0, total: 0 };
        stats[c].repos++;
        stats[c].total++;
      });
    });

    bookmarks.forEach(b => {
      const colls = new Set();
      if (b.category && b.category !== 'All') colls.add(b.category);
      if (Array.isArray(b.collections)) {
        b.collections.forEach(c => { if (c && c !== 'All') colls.add(c); });
      }
      colls.forEach(c => {
        if (!stats[c]) stats[c] = { prompts: 0, repos: 0, bookmarks: 0, total: 0 };
        stats[c].bookmarks++;
        stats[c].total++;
      });
    });

    return stats;
  }, [categories, prompts, repositories, bookmarks]);

  return {
    collections: categories,
    setCollections: setCategories,
    collectionColors: categoryColors,
    setCollectionColors: setCategoryColors,
    updateCollectionColor,
    addCollection,
    renameCollection,
    deleteCollection,
    reorderCollection,
    assignResourceToCollection,
    removeResourceFromCollection,
    collectionStats
  };
}
