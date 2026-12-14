import { Annotation } from '../engine/pdf-engine';

const DB_NAME = 'PdfEditorRecovery';
const STORE_NAME = 'recoveryData';

export type RecoveryPayload = {
  data: Uint8Array;
  annotations: Annotation[];
};

function getDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function getKey(recoveryScope: string, fileId: string, revision: string) {
  return `${recoveryScope}_${fileId}_${revision}`;
}

export async function saveRecoveryState(
  recoveryScope: string,
  fileId: string,
  revision: string,
  payload: RecoveryPayload,
): Promise<void> {
  const db = await getDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE_NAME, 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    const key = getKey(recoveryScope, fileId, revision);
    
    const request = store.put(payload, key);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

export async function loadRecoveryState(
  recoveryScope: string,
  fileId: string,
  revision: string,
): Promise<RecoveryPayload | null> {
  const db = await getDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE_NAME, 'readonly');
    const store = transaction.objectStore(STORE_NAME);
    const key = getKey(recoveryScope, fileId, revision);
    
    const request = store.get(key);
    request.onsuccess = () => {
      const res = request.result;
      if (!res) {
        resolve(null);
      } else if (res instanceof Uint8Array) {
        resolve({ data: res, annotations: [] });
      } else {
        resolve(res as RecoveryPayload);
      }
    };
    request.onerror = () => reject(request.error);
  });
}

export async function clearRecoveryState(
  recoveryScope: string,
  fileId: string,
  revision: string,
): Promise<void> {
  const db = await getDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE_NAME, 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    const key = getKey(recoveryScope, fileId, revision);
    
    const request = store.delete(key);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}
