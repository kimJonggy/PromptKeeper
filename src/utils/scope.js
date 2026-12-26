export const ACTIVE_SCOPE_KEY = 'pk_active_scope';
export const SCOPE_UPLOAD_FLAG = 'pk_scope_upload_local';

const GLOBAL_KEYS = new Set([
  ACTIVE_SCOPE_KEY,
  SCOPE_UPLOAD_FLAG,
  'pk_theme',
  'pk_accent',
  'pk_view_mode',
  'pk_onboarding_v1',
  'pk_storage_driver',
  'pk_migrated_v2'
]);

export const SCOPED_DATA_KEYS = [
  'pk_prompts_v2',
  'pk_repositories',
  'pk_bookmarks',
  'pk_categories',
  'pk_cat_colors',
  'pk_model_colors',
  'pk_recent_items'
];

export function getActiveScope() {
  try {
    return localStorage.getItem(ACTIVE_SCOPE_KEY) || 'local';
  } catch {
    return 'local';
  }
}

export function setActiveScope(scope) {
  try {
    localStorage.setItem(ACTIVE_SCOPE_KEY, scope || 'local');
  } catch {
    // storage unavailable
  }
}

export function scopedKey(key, scope = getActiveScope()) {
  if (!key || typeof key !== 'string' || !key.startsWith('pk_')) return key;
  if (GLOBAL_KEYS.has(key) || key.startsWith('pk_last_pulled_at')) return key;
  if (!scope || scope === 'local') return key;
  return `${key}@${scope}`;
}

export function getScopedItem(key, scope = getActiveScope()) {
  try {
    return localStorage.getItem(scopedKey(key, scope));
  } catch {
    return null;
  }
}

export function setScopedItem(key, value, scope = getActiveScope()) {
  try {
    localStorage.setItem(scopedKey(key, scope), value);
  } catch {
    // storage unavailable
  }
}

export function removeScopedItem(key, scope = getActiveScope()) {
  try {
    localStorage.removeItem(scopedKey(key, scope));
  } catch {
    // storage unavailable
  }
}

export function dbNameForScope(scope = getActiveScope()) {
  if (!scope || scope === 'local') return 'PromptKeeperDB';
  return `PromptKeeperDB:${scope}`;
}

export function clearScopeStorage(scope = getActiveScope()) {
  try {
    const keysToRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key) continue;
      if (key === ACTIVE_SCOPE_KEY) continue;
      if (scope && scope !== 'local') {
        if (key.endsWith(`@${scope}`) || GLOBAL_KEYS.has(key)) keysToRemove.push(key);
      } else if (key.startsWith('pk_') && !key.includes('@')) {
        keysToRemove.push(key);
      }
    }
    if (scope && scope !== 'local') {
      keysToRemove.push(`pk_last_pulled_at:${scope}`);
    }
    keysToRemove.forEach(k => localStorage.removeItem(k));
  } catch {
    // storage unavailable
  }
}
