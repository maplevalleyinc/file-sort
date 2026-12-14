type MapWithInsertion<K, V> = Map<K, V> & {
  getOrInsert?: (key: K, value: V) => V;
  getOrInsertComputed?: (key: K, callback: (key: K) => V) => V;
};

export {};

const prototype = Map.prototype as MapWithInsertion<unknown, unknown>;

if (!prototype.getOrInsert) {
  Object.defineProperty(prototype, 'getOrInsert', {
    configurable: true,
    writable: true,
    value<K, V>(this: Map<K, V>, key: K, value: V) {
      if (!this.has(key)) this.set(key, value);
      return this.get(key) as V;
    },
  });
}

if (!prototype.getOrInsertComputed) {
  Object.defineProperty(prototype, 'getOrInsertComputed', {
    configurable: true,
    writable: true,
    value<K, V>(this: Map<K, V>, key: K, callback: (key: K) => V) {
      if (!this.has(key)) this.set(key, callback(key));
      return this.get(key) as V;
    },
  });
}

// PDF.js does not publish a declaration for its worker entry, but Vite
// resolves and bundles this module as the worker implementation.
// @ts-expect-error Worker entry has no published TypeScript declaration.
await import('pdfjs-dist/build/pdf.worker.mjs');