// Sounds that belong to this browser alone. Another device in the network may change the sounds as it likes: its
// changes stay here (IndexedDB), and the computer that runs Agent Lab keeps its own.

/** Things by name. A preset or a file of it is called like its address on the server. */
export interface Keep {
  all(): Promise<Map<string, unknown>>;
  get(name: string): Promise<unknown>;
  /** Everything or nothing: what is undefined goes. */
  put(changes: Map<string, unknown>): Promise<void>;
}

const table = 'sounds';
const done = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

/** The store of this browser, or null where it has none (some private windows). */
export async function openKeep(): Promise<Keep | null> {
  try {
    const opening = indexedDB.open('agent-lab', 1);
    opening.onupgradeneeded = () => { opening.result.createObjectStore(table); };
    const db = await done(opening), read = () => db.transaction(table).objectStore(table);
    return {
      async all() {
        const store = read(), [names, values] = await Promise.all([done(store.getAllKeys()), done(store.getAll())]);
        return new Map(names.map((name, i) => [String(name), values[i]]));
      },
      get: name => done(read().get(name)),
      put: changes => new Promise((resolve, reject) => {
        const work = db.transaction(table, 'readwrite'), store = work.objectStore(table);
        for (const [name, value] of changes) if (value === undefined) store.delete(name); else store.put(value, name);
        work.oncomplete = () => resolve();
        work.onerror = work.onabort = () => reject(work.error);
      }),
    };
  } catch { return null; }
}
