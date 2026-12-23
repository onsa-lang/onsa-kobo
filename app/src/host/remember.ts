// One small store in the browser for what is not text: a folder handle can be kept only in IndexedDB.

const STORE = 'kept';

function open(): Promise<IDBDatabase> {
  const request = indexedDB.open('onsa-kobo', 1);
  request.onupgradeneeded = () => { request.result.createObjectStore(STORE); };
  return done(request);
}

function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function remember(key: string, value: unknown): Promise<void> {
  const db = await open();
  try {
    await done(db.transaction(STORE, 'readwrite').objectStore(STORE).put(value, key));
  } finally {
    db.close();
  }
}

export async function recall<T>(key: string): Promise<T | undefined> {
  const db = await open();
  try {
    return await done(db.transaction(STORE).objectStore(STORE).get(key)) as T | undefined;
  } finally {
    db.close();
  }
}
