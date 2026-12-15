import { setImmediate as nextTurn } from "node:timers/promises";

// Models the idb API used by the repository. Each write transaction works on
// isolated maps; the test only observes the maps after tx.done commits them.
export function catalogDouble(database, hooks = {}) {
  const pick = (records, range, count) => [...records.keys()]
    .sort((a, b) => a < b ? -1 : a > b ? 1 : 0)
    .filter(key => !range || ((range.open ? key > range.lower : key >= range.lower) &&
      (range.upper === undefined || key <= range.upper)))
    .slice(0, count ?? records.size);
  const clone = value => structuredClone(value);

  function transaction(names, mode = "readonly") {
    const selected = [names].flat();
    const views = new Map(selected.map(name => [name, new Map(database.stores.get(name).records)]));
    const changes = [];
    let aborted = false;
    let failed;
    const done = nextTurn().then(async () => {
      if (aborted || failed) throw failed ?? new Error("Transaction aborted");
      if (mode === "readwrite") {
        await hooks.beforeCommit?.(changes);
        if (aborted) throw new Error("Transaction aborted");
        for (const [name, records] of views) database.stores.get(name).records = records;
        await hooks.afterCommit?.(changes);
      }
    });
    void done.catch(() => {});

    function objectStore(name) {
      const records = views.get(name);
      assertStore(records, name);
      const schema = database.stores.get(name);
      async function write(op, key, value) {
        const change = { name, op, key, value: clone(value) };
        changes.push(change);
        try { hooks.beforeWrite?.(change); }
        catch (error) { failed = error; throw error; }
        if (op === "clear") records.clear();
        else if (op === "delete") records.delete(key);
        else records.set(key, clone(value));
        return key;
      }
      return {
        put: (value, key = value[schema.keyPath]) => write("put", key, value),
        delete: key => write("delete", key),
        clear: () => write("clear"),
        count: async () => records.size,
        get: async key => {
          const value = clone(records.get(key));
          return hooks.read ? hooks.read(name, key, value, changes) : value;
        },
        getAll: async (range, count) => {
          const values = pick(records, range, count).map(key => clone(records.get(key)));
          return hooks.read ? hooks.read(name, undefined, values, changes) : values;
        },
        getAllKeys: async (range, count) => pick(records, range, count),
        index: index => ({
          get: async key => clone([...records.values()].find(value => value[schema.indexes.get(index)] === key)),
          count: async key => [...records.values()].filter(value => value[schema.indexes.get(index)] === key).length
        })
      };
    }
    return { objectStore, store: selected.length === 1 ? objectStore(selected[0]) : undefined,
      done, abort: () => { aborted = true; } };
  }

  const db = {
    createObjectStore(name, { keyPath } = {}) {
      const schema = { keyPath, indexes: new Map(), records: new Map() };
      database.stores.set(name, schema);
      return { createIndex: (index, path) => schema.indexes.set(index, path) };
    },
    close() {},
    transaction,
    async get(name, key) {
      const tx = transaction(name);
      const result = await tx.store.get(key);
      await tx.done;
      return result;
    },
    async put(name, item, key) {
      const tx = transaction(name, "readwrite");
      await tx.store.put(item, key);
      await tx.done;
    },
    async getFromIndex(name, index, key) {
      const tx = transaction(name);
      const result = await tx.store.index(index).get(key);
      await tx.done;
      return result;
    },
    async getAllFromIndex(name, index, key) {
      const schema = database.stores.get(name);
      return clone([...schema.records.values()].filter(value => value[schema.indexes.get(index)] === key));
    },
    async countFromIndex(name, index, key) {
      const tx = transaction(name);
      const result = await tx.store.index(index).count(key);
      await tx.done;
      return result;
    },
    async delete(name, key) {
      const tx = transaction(name, "readwrite");
      await tx.store.delete(key);
      await tx.done;
    },
    async clear(name) {
      const tx = transaction(name, "readwrite");
      await tx.store.clear();
      await tx.done;
    }
  };

  return {
    async open(_name, version, callbacks) {
      if (database.version > version) throw new Error("VersionError");
      if (database.version < version) {
        callbacks.upgrade(db, database.version);
        database.version = version;
      }
      return db;
    },
    snapshot() {
      const meta = database.stores.get("meta")?.records.get("catalog");
      if (!meta) return undefined;
      const state = {
        schemaVersion: 1, settings: meta.settings, ui: meta.ui,
        rootCollectionIds: [], childCollectionIdsByParentId: {}, cardIdsByCollectionId: {},
        collectionsById: Object.fromEntries(database.stores.get("collections").records),
        cardsById: Object.fromEntries([...database.stores.get("cards").records].map(([id, card]) => {
          const { normalizedUrl: _lookup, ...value } = card;
          return [id, value];
        })),
        tagsById: Object.fromEntries(database.stores.get("tags").records)
      };
      for (const [key, ids] of database.stores.get("orders").records) {
        if (key === "root") state.rootCollectionIds = ids;
        else if (key.startsWith("cards:")) state.cardIdsByCollectionId[key.slice(6)] = ids;
        else state.childCollectionIdsByParentId[key.slice(9)] = ids;
      }
      return clone(state);
    },
    recovery() {
      const store = database.stores.get("recovery")?.records;
      const header = store?.get("header");
      if (!header) return undefined;
      const cardsById = {};
      for (let i = 0; i < header.chunks; i++) {
        for (const card of store.get(i)) cardsById[card.id] = card;
      }
      return clone({ id: header.id, createdAt: header.createdAt, state: { ...header.library, cardsById } });
    }
  };
}

function assertStore(store, name) {
  if (!store) throw new Error(`Missing test store ${name}`);
}
