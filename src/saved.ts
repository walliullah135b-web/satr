import type { ScanResult } from './engine/scan.worker';
import type { Edits } from './types';

/*
 * Outlines and choices are kept per file, in this browser only. The video itself is never copied.
 * Outlines are large and never change, so they are stored apart from the small, often-saved edits.
 */
const KEEP = 12;
const key = (f: File) => `${f.name}:${f.size}:${f.lastModified}`;

const db = () => new Promise<IDBDatabase>((resolve, reject) => {
  const r = indexedDB.open('satr', 1);
  r.onupgradeneeded = () => { for (const s of ['scans', 'edits']) r.result.createObjectStore(s); };
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});
const wait = <T,>(r: IDBRequest<T>) => new Promise<T>((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });

export async function loadSaved(file: File): Promise<{ scan: ScanResult; edits: Edits | undefined } | null> {
  try {
    const t = (await db()).transaction(['scans', 'edits']);
    const scan = (await wait(t.objectStore('scans').get(key(file)))) as { scan: ScanResult } | undefined;
    const edits = (await wait(t.objectStore('edits').get(key(file)))) as Edits | undefined;
    return scan ? { scan: scan.scan, edits } : null;
  } catch { return null; }
}

/** Saving is a convenience: if storage is full or blocked, work simply continues unsaved. */
export async function saveScan(file: File, scan: ScanResult) {
  try {
    const store = (await db()).transaction('scans', 'readwrite').objectStore('scans');
    await wait(store.put({ scan, at: Date.now() }, key(file)));
    const keys = await wait(store.getAllKeys());
    if (keys.length <= KEEP) return;
    const ages = await Promise.all(keys.map(async (k) => ({ k, at: ((await wait(store.get(k))) as { at: number }).at })));
    ages.sort((a, b) => b.at - a.at).slice(KEEP).forEach(({ k }) => store.delete(k));
  } catch { /* unsaved */ }
}

export async function saveEdits(file: File, edits: Edits) {
  try { await wait((await db()).transaction('edits', 'readwrite').objectStore('edits').put(edits, key(file))); } catch { /* unsaved */ }
}
