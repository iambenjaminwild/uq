/** Studio draft persistence in IndexedDB — survives much larger payloads than
 *  localStorage (full undo history included) and never blocks the main thread
 *  on serialisation of a 3,000-note chart. One object store, key = draft key. */

const DB_NAME = 'uq-studio';
const STORE = 'drafts';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
  });
}

async function tx<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const req = run(t.objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
      t.onerror = () => reject(t.error ?? new Error('IndexedDB transaction failed'));
    });
  } finally {
    db.close();
  }
}

export function idbPut(key: string, value: unknown): Promise<void> {
  return tx('readwrite', s => s.put(value, key)).then(() => undefined);
}

export function idbGet<T>(key: string): Promise<T | undefined> {
  return tx('readonly', s => s.get(key)) as Promise<T | undefined>;
}

export function idbDel(key: string): Promise<void> {
  return tx('readwrite', s => s.delete(key)).then(() => undefined);
}

/** Every draft record as [key, value] pairs — for the dashboard drafts list. */
export function idbAll<T>(): Promise<[string, T][]> {
  return tx('readonly', s => s.getAll() as IDBRequest<T[]>)
    .then(async values => {
      const keys = await tx('readonly', s => s.getAllKeys() as IDBRequest<IDBValidKey[]>);
      return keys.map((k, i) => [String(k), values[i]] as [string, T]);
    });
}
