// Ключи совпадают с первой версией редактора, чтобы перенести именованные проекты.
export const projectPrefix = 'cup-holder-3d:project:v1:';
export const activeKey = 'cup-holder-3d:active:v1';

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function openProjectStorage() {
  const request = indexedDB.open('cup-holder-3d', 1);
  request.onupgradeneeded = () => {
    const store = request.result.createObjectStore('projects');
    // Старое хранилище может быть отключено независимо от IndexedDB.
    let legacy: Storage;
    try {
      legacy = window.localStorage;
    } catch {
      return;
    }
    for (const key of Object.keys(legacy)) {
      if (key === activeKey || key.startsWith(projectPrefix)) {
        const value = legacy.getItem(key);
        if (value !== null) store.put(value, key);
      }
    }
  };
  const db = await result(request);
  return {
    read<T>(key: string): Promise<T | undefined> {
      return result(db.transaction('projects').objectStore('projects').get(key));
    },
    keys() {
      return result(db.transaction('projects').objectStore('projects').getAllKeys());
    },
    // Выбор активного проекта и его данные фиксируются одной транзакцией.
    write(active: string, value?: object, options: { create?: boolean; previous?: string; select?: boolean } = {}): Promise<void> {
      const { create, previous, select = true } = options;
      const tx = db.transaction('projects', 'readwrite');
      const store = tx.objectStore('projects');
      if (value !== undefined) {
        if (previous !== undefined) store.put(value, projectPrefix + previous);
        if (create) store.add(value, projectPrefix + active);
        else store.put(value, projectPrefix + active);
      }
      if (select) store.put(active, activeKey);
      return new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
      });
    },
  };
}
