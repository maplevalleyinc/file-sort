type MapWithInsertion<K, V> = Map<K, V> & {
  getOrInsert?: (key: K, value: V) => V;
  getOrInsertComputed?: (key: K, callback: (key: K) => V) => V;
};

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

const pdfjs = await import('pdfjs-dist');

export const GlobalWorkerOptions = pdfjs.GlobalWorkerOptions;
export const getDocument = pdfjs.getDocument;
export const TextLayer = pdfjs.TextLayer;
export const XfaLayer = pdfjs.XfaLayer;