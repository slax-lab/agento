import { readVisual } from './visual-document.mjs';

const maxEntries = 24;
const maxChars = 512 * 1024;
const maxState = 32 * 1024;
const freshFor = 5 * 60_000;

// The DSH webview owns this cache. Do not send widget state to an Agent.
// Storage is optional (e.g. a private webview). Keep the memory path usable.
function previewStorage() {
  let ready;
  function database() {
    return ready ??= new Promise((resolve, reject) => {
      const request = indexedDB.open('agent-connect-previews', 1);
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore('documents', { keyPath: 'key' });
        store.createIndex('saved', 'saved');
      };
      request.onerror = request.onblocked = reject;
      request.onsuccess = () => resolve(request.result);
    }).catch(() => null);
  }
  return {
    async read(key) {
      const db = await database();
      if (!db) return;
      return new Promise((resolve, reject) => {
        const request = db.transaction('documents').objectStore('documents').get(key);
        request.onsuccess = () => resolve(request.result);
        request.onerror = reject;
      });
    },
    async write(key, doc) {
      const db = await database();
      if (!db) return;
      const store = db.transaction('documents', 'readwrite').objectStore('documents');
      if (!doc) { store.delete(key); return; }
      store.put(doc);
      const keys = store.index('saved').getAllKeys();
      keys.onsuccess = () => {
        for (const old of keys.result.slice(0, -maxEntries)) store.delete(old);
      };
    },
    close() { ready?.then(db => db?.close()); },
  };
}

export class PreviewCache {
  documents = new Map();
  pending = new Map();
  constructor(files, storage = previewStorage()) {
    this.files = files;
    this.storage = storage;
  }

  remember(doc) {
    this.documents.delete(doc.key);
    if (doc.html.length <= maxChars) {
      this.documents.set(doc.key, doc);
      if (this.documents.size > maxEntries) this.documents.delete(this.documents.keys().next().value);
    }
  }

  async load(key, sid, path, force, signal) {
    const old = this.documents.get(key) ?? await this.storage.read(key).catch(() => null);
    signal.throwIfAborted();
    if (!force && old && Date.now() - old.saved < freshFor) {
      this.remember(old);
      return { doc: old };
    }
    let html;
    try {
      html = await readVisual(this.files, sid, path, signal);
    } catch (error) {
      signal.throwIfAborted();
      if (old && /离线|offline|disconnect|超时|timed? ?out/i.test(error.message)) {
        this.remember(old);
        return { doc: old, offline: true };
      }
      this.documents.delete(key);
      void this.storage.write(key, null).catch(() => {});
      throw error;
    }
    const doc = { key, html, saved: Date.now(), state: old?.html === html ? old.state : null };
    this.remember(doc);
    void this.storage.write(key, html.length <= maxChars ? doc : null).catch(() => {});
    return { doc };
  }

  // Multiple copies of a fence share the read but never share a live frame.
  read(sid, path, force, signal) {
    signal.throwIfAborted();
    const key = JSON.stringify([sid, path]);
    let job = this.pending.get(key);
    if (!job) {
      const controller = new AbortController();
      job = { controller, readers: 0 };
      this.pending.set(key, job);
      job.result = this.load(key, sid, path, force, controller.signal).finally(() => {
        if (this.pending.get(key) === job) this.pending.delete(key);
      });
    }
    job.readers++;
    const release = () => {
      if (--job.readers || this.pending.get(key) !== job) return;
      this.pending.delete(key);
      job.controller.abort();
    };
    signal.addEventListener('abort', release, { once: true });
    return job.result.finally(() => signal.removeEventListener('abort', release));
  }

  save(doc, state) {
    if (!doc || this.documents.get(doc.key) !== doc || typeof state !== 'string' ||
        state.length > maxState || state === doc.state) return;
    try { JSON.parse(state); } catch { return; }
    doc.state = state;
    void this.storage.write(doc.key, doc).catch(() => {});
  }

  close() {
    for (const job of this.pending.values()) job.controller.abort();
    this.pending.clear();
    this.documents.clear();
    this.storage.close();
  }
}
