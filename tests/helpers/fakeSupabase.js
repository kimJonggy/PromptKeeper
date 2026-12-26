/**
 * Test-only in-memory fake of the small Supabase query builder surface used by syncEngine.
 * Mirrors the server trigger that sets resources.updated_at / collections.updated_at.
 */
export function createFakeSupabase() {
  const tables = {};
  const state = {
    user: { id: 'user-1' },
    writes: [],
    failures: [],
    now: () => new Date().toISOString(),
    delayMs: 0,
    useServerClock: true,
  };

  function ensure(name) {
    if (!tables[name]) tables[name] = [];
    return tables[name];
  }

  function pkFor(table, row) {
    switch (table) {
      case 'resources':
        return row.id;
      case 'prompts':
      case 'repositories':
      case 'bookmarks':
        return row.resource_id;
      case 'collections':
        return `${row.user_id}::${row.id}`;
      case 'resource_collections':
        return `${row.user_id}::${row.resource_id}::${row.collection_id}`;
      case 'prompt_versions':
        return row.id;
      default:
        return JSON.stringify(row);
    }
  }

  function findIndex(table, row) {
    return ensure(table).findIndex(r => pkFor(table, r) === pkFor(table, row));
  }

  class Builder {
    constructor(tableName) {
      this.tableName = tableName;
      this.filters = [];
      this.action = null;
      this.payload = null;
      this.updateData = null;
      this.singleMode = null;
      this.orderSpec = null;
      this.selectCols = null;
    }

    select(cols) { this.selectCols = cols; return this; }
    upsert(data) { this.action = 'upsert'; this.payload = data; return this; }
    update(data) { this.action = 'update'; this.updateData = data; return this; }
    delete() { this.action = 'delete'; return this; }
    eq(key, value) { this.filters.push(['eq', key, value]); return this; }
    gt(key, value) { this.filters.push(['gt', key, value]); return this; }
    match(obj) {
      Object.entries(obj).forEach(([k, v]) => this.filters.push(['eq', k, v]));
      return this;
    }
    order(key, opts = {}) { this.orderSpec = [key, opts]; return this; }
    single() { this.singleMode = 'single'; return this; }
    maybeSingle() { this.singleMode = 'maybe'; return this; }

    _filtered(rows) {
      let out = [...rows];
      for (const [op, key, value] of this.filters) {
        if (op === 'eq') out = out.filter(r => r[key] === value);
        if (op === 'gt') out = out.filter(r => r[key] > value);
      }
      if (this.orderSpec) {
        const [key, opts] = this.orderSpec;
        const dir = opts.ascending === false ? -1 : 1;
        out.sort((a, b) => (a[key] > b[key] ? 1 : a[key] < b[key] ? -1 : 0) * dir);
      }
      return out;
    }

    async _run() {
      if (state.delayMs) await new Promise(r => setTimeout(r, state.delayMs));
      const action = this.action || 'select';
      const failure = state.failures.find(fn => fn({ table: this.tableName, action, builder: this }));
      if (failure) {
        const err = typeof failure === 'function' ? new Error('Injected fake failure') : failure;
        return { data: null, error: err };
      }

      const rows = ensure(this.tableName);

      if (action === 'select') {
        const out = this._filtered(rows);
        if (this.singleMode === 'single') {
          if (out.length === 0) return { data: null, error: { code: 'PGRST116', message: 'not found' } };
          return { data: { ...out[0] }, error: null };
        }
        if (this.singleMode === 'maybe') {
          return { data: out[0] ? { ...out[0] } : null, error: null };
        }
        return { data: out.map(r => ({ ...r })), error: null };
      }

      if (action === 'upsert') {
        const list = Array.isArray(this.payload) ? this.payload : [this.payload];
        for (const raw of list) {
          const row = { ...raw };
          if (this.tableName === 'resources' || this.tableName === 'collections') {
            if (state.useServerClock) row.updated_at = state.now();
            if (this.tableName === 'resources' && !row.created_at) row.created_at = state.now();
          }
          const idx = findIndex(this.tableName, row);
          if (idx >= 0) rows[idx] = { ...rows[idx], ...row };
          else rows.push(row);
        }
        state.writes.push({ table: this.tableName, action, payload: this.payload });
        return { data: null, error: null };
      }

      if (action === 'update') {
        for (const row of this._filtered(rows)) {
          Object.assign(row, this.updateData);
          if ((this.tableName === 'resources' || this.tableName === 'collections') && state.useServerClock) {
            row.updated_at = state.now();
          }
        }
        state.writes.push({ table: this.tableName, action, payload: this.updateData, filters: this.filters });
        return { data: null, error: null };
      }

      if (action === 'delete') {
        const doomed = new Set(this._filtered(rows));
        tables[this.tableName] = rows.filter(r => !doomed.has(r));
        state.writes.push({ table: this.tableName, action, filters: this.filters });
        return { data: null, error: null };
      }

      return { data: null, error: null };
    }

    then(resolve, reject) {
      return this._run().then(resolve, reject);
    }
  }

  return {
    tables,
    state,
    from(name) { return new Builder(name); },
    reset() {
      Object.keys(tables).forEach(k => delete tables[k]);
      state.writes = [];
      state.failures = [];
      state.user = { id: 'user-1' };
      state.delayMs = 0;
      state.useServerClock = true;
      state.now = () => new Date().toISOString();
    },
    failWith(fn) { state.failures.push(fn); },
  };
}
