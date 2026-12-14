import {
  PDFDocument,
  degrees,
} from 'pdf-lib';
import type * as pdfjsLib from 'pdfjs-dist';
import * as pdfjsRuntime from './pdfjs';
import {
  applyEditableTextAnnotations,
  type EditableTextAnnotation,
  type PdfRect,
} from './free-text';
import { applyEditableVisualAnnotations } from './editable-visual-annotations';
// Bundle a small compatibility entry before PDF.js starts in its worker.
import pdfjsWorker from './pdfjs-worker.ts?worker&url';

pdfjsRuntime.GlobalWorkerOptions.workerSrc = pdfjsWorker;

export type Point = { x: number; y: number };

export type HighlightQuad = {
  // PDF.js viewport coordinates at scale 1 (top-left canvas coordinate system).
  points: [Point, Point, Point, Point];
  // Native PDF user-space coordinates, retained so rotated pages flush exactly.
  pdfPoints: [Point, Point, Point, Point];
};

export type TextHighlightSegment = {
  index: number;
  isWhitespace: boolean;
  quad: HighlightQuad;
};

export type StampPreset = 'COMPLETED' | 'APPROVED' | 'NEEDS REVIEW';

export type Annotation = {
  id: string;
  pageIndex: number;
  type: 'pen' | 'highlight' | 'text' | 'signature' | 'stamp';
  points?: Point[]; // for pen, legacy highlight, signature
  pdfPoints?: Point[]; // native PDF user-space points for rotation-safe strokes
  quads?: HighlightQuad[]; // text-geometry highlights
  color?: string;
  opacity?: number;
  width?: number;
  text?: string;
  x?: number; // text/stamp x position in pdf coords (bottom-left origin)
  y?: number; // text/stamp y position in pdf coords
  size?: number;
  stampType?: StampPreset;
} & Partial<Omit<EditableTextAnnotation, 'id' | 'pageIndex' | 'type'>>;

export type { PdfRect };

export async function fetchPdfBytes(url: string): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch PDF: ${res.statusText}`);
  const arrayBuffer = await res.arrayBuffer();
  return new Uint8Array(arrayBuffer);
}

export async function loadPdfProxy(bytes: Uint8Array): Promise<pdfjsLib.PDFDocumentProxy> {
  // PDF.js may transfer its input buffer to the worker. Preserve the editor's
  // source bytes because pdf-lib still needs them for structural edits/saves.
  const loadingTask = pdfjsRuntime.getDocument({
    data: bytes.slice(),
    // Foxit renders XFA-based invoices/forms automatically. PDF.js leaves
    // their page canvas blank unless XFA parsing is explicitly enabled.
    enableXfa: true,
    useSystemFonts: true,
  });
  return await loadingTask.promise;
}

export type LoadedPdfSource = {
  bytes: Uint8Array;
  proxy: pdfjsLib.PDFDocumentProxy;
};

type PdfBytesPreload = {
  promise: Promise<Uint8Array>;
  expires: ReturnType<typeof setTimeout>;
};

const PDF_PRELOAD_TTL_MS = 30_000;
const pdfBytesPreloads = new Map<string, PdfBytesPreload>();

function startPdfBytesPreload(url: string): PdfBytesPreload {
  const existing = pdfBytesPreloads.get(url);
  if (existing) return existing;

  const promise = fetchPdfBytes(url);
  const preload: PdfBytesPreload = {
    promise,
    expires: setTimeout(() => {
      if (pdfBytesPreloads.get(url) === preload) {
        pdfBytesPreloads.delete(url);
      }
    }, PDF_PRELOAD_TTL_MS),
  };
  pdfBytesPreloads.set(url, preload);
  void promise.catch(() => {
    if (pdfBytesPreloads.get(url) === preload) {
      clearTimeout(preload.expires);
      pdfBytesPreloads.delete(url);
    }
  });
  return preload;
}

async function takePdfBytes(url: string): Promise<Uint8Array> {
  const preload = pdfBytesPreloads.get(url);
  if (preload) {
    clearTimeout(preload.expires);
    pdfBytesPreloads.delete(url);
    return await preload.promise;
  }
  return await fetchPdfBytes(url);
}

export async function loadPdfSource(url: string): Promise<LoadedPdfSource> {
  const bytes = await takePdfBytes(url);
  const proxy = await loadPdfProxy(bytes);
  return { bytes, proxy };
}

export function preloadPdfSource(url: string): void {
  void startPdfBytesPreload(url).promise.catch(() => undefined);
}

/**
 * Renders the first page of a PDF to a JPEG blob for grid thumbnails.
 * The input bytes are single-use here (PDF.js may transfer them to the
 * worker), so callers must pass bytes they do not need afterwards.
 */
export async function renderPdfFirstPageBlob(
  bytes: Uint8Array,
  targetWidth: number,
): Promise<Blob> {
  const loadingTask = pdfjsRuntime.getDocument({ data: bytes });
  try {
    const proxy = await loadingTask.promise;
    const page = await proxy.getPage(1);
    const baseViewport = page.getViewport({ scale: 1 });
    const scale = targetWidth / baseViewport.width;
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not get 2d context');
    // JPEG has no alpha channel; fill white so transparent regions don't
    // encode as black.
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport, canvas }).promise;
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.85),
    );
    if (!blob) throw new Error('Thumbnail encoding failed');
    (blob as Blob & { pages?: number }).pages = proxy.numPages;
    return blob;
  } finally {
    try {
      // Destroying the loading task tears down the worker-side document too.
      await loadingTask.destroy();
    } catch {
      // Destroying a worker document is best-effort cleanup.
    }
  }
}

export async function renderPageToCanvas(
  pdfProxy: pdfjsLib.PDFDocumentProxy,
  pageIndex: number,
  canvas: HTMLCanvasElement,
  scale: number = 1.0
) {
  const page = await pdfProxy.getPage(pageIndex + 1); // 1-based index
  const viewport = page.getViewport({ scale });
  
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error("Could not get 2d context");

  const renderContext = {
    canvasContext: ctx,
    viewport: viewport,
    canvas: canvas,
  };
  
  await page.render(renderContext).promise;
  return viewport;
}

/**
 * Builds highlightable text segments in the same scale-1, top-left coordinate
 * system used by PdfCanvas. Native PDF points are kept alongside the viewport
 * quad because a simple Y flip is not sufficient for rotated pages.
 */
export async function getPageTextHighlightSegments(
  page: pdfjsLib.PDFPageProxy,
  suppliedTextContent?: Awaited<ReturnType<pdfjsLib.PDFPageProxy['getTextContent']>>,
  advanceFractionsByTextItem?: number[][],
): Promise<TextHighlightSegment[]> {
  const viewport = page.getViewport({ scale: 1 });
  const textContent = suppliedTextContent ?? await page.getTextContent();
  const segments: TextHighlightSegment[] = [];
  let textItemIndex = 0;

  for (const item of textContent.items) {
    if (!('str' in item)) continue;
    const measuredAdvanceFractions =
      advanceFractionsByTextItem?.[textItemIndex];
    textItemIndex += 1;
    if (!item.str || item.width <= 0) continue;

    const [a, b, c, d, e, f] = item.transform;
    const horizontalLength = Math.hypot(a, b);
    const verticalLength = Math.hypot(c, d);
    if (horizontalLength === 0 || verticalLength === 0) continue;

    const style = textContent.styles[item.fontName];
    const ascent = style?.ascent ?? 0.9;
    const descent = style?.descent ?? -0.2;
    const hx = (a / horizontalLength) * item.width;
    const hy = (b / horizontalLength) * item.width;
    const topX = c * ascent;
    const topY = d * ascent;
    const bottomX = c * descent;
    const bottomY = d * descent;

    // PDF.js text items often contain an entire word or line. Split their
    // geometry into character-sized segments so text highlighting can begin
    // and end near the pointer instead of selecting the whole PDF.js item.
    // The interpolation follows the item's transformed baseline, so rotated
    // text and rotated pages retain correct native PDF coordinates.
    const characters = Array.from(item.str);
    const advanceFractions =
      measuredAdvanceFractions?.length === characters.length
        ? measuredAdvanceFractions
        : characters.map((_, index) => (index + 1) / characters.length);
    for (let characterIndex = 0; characterIndex < characters.length; characterIndex += 1) {
      const startFraction =
        characterIndex === 0 ? 0 : advanceFractions[characterIndex - 1];
      const endFraction = advanceFractions[characterIndex];
      if (endFraction - startFraction < 0.0001) continue;
      const startX = hx * startFraction;
      const startY = hy * startFraction;
      const endX = hx * endFraction;
      const endY = hy * endFraction;
      const pdfPoints: HighlightQuad['pdfPoints'] = [
        { x: e + startX + bottomX, y: f + startY + bottomY },
        { x: e + endX + bottomX, y: f + endY + bottomY },
        { x: e + endX + topX, y: f + endY + topY },
        { x: e + startX + topX, y: f + startY + topY },
      ];
      const points = pdfPoints.map(({ x, y }) => {
        const [viewportX, viewportY] = viewport.convertToViewportPoint(x, y);
        return { x: viewportX, y: viewportY };
      }) as HighlightQuad['points'];

      segments.push({
        index: segments.length,
        isWhitespace: /^\s$/u.test(characters[characterIndex]),
        quad: { points, pdfPoints },
      });
    }
  }

  return segments;
}

// Writes buffered edits as standard PDF annotation objects so they remain
// editable after reopening rather than being flattened into page content.
export async function applyAnnotations(bytes: Uint8Array, annotations: Annotation[]): Promise<Uint8Array> {
  if (annotations.length === 0) return bytes;
  const doc = await PDFDocument.load(bytes);
  const normalizedAnnotations = annotations.map(annotation => {
    const page = doc.getPage(annotation.pageIndex);
    if (!page) return annotation;
    const { height } = page.getSize();
    if (
      (annotation.type === 'pen' || annotation.type === 'signature') &&
      !annotation.pdfPoints?.length &&
      annotation.points?.length
    ) {
      return {
        ...annotation,
        pdfPoints: annotation.points.map(point => ({
          x: point.x,
          y: height - point.y,
        })),
      };
    }
    if (
      annotation.type === 'stamp' &&
      !annotation.pdfRect &&
      annotation.x !== undefined &&
      annotation.y !== undefined
    ) {
      const text = annotation.stampType ?? 'STAMP';
      return {
        ...annotation,
        pdfRect: {
          x: annotation.x - 5,
          y: height - annotation.y - 29,
          width: text.length * 15 + 10,
          height: 34,
        },
      };
    }
    return annotation;
  });
  await applyEditableTextAnnotations(
    doc,
    normalizedAnnotations.filter(
      (annotation): annotation is Annotation & EditableTextAnnotation =>
        annotation.type === 'text',
    ),
  );
  await applyEditableVisualAnnotations(doc, normalizedAnnotations);
  
  return await doc.save();
}

export async function rotatePage(bytes: Uint8Array, pageIndex: number, angle: number): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes);
  const page = doc.getPage(pageIndex);
  const current = page.getRotation().angle;
  page.setRotation(degrees(current + angle));
  return await doc.save();
}

export async function deletePage(bytes: Uint8Array, pageIndex: number): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes);
  doc.removePage(pageIndex);
  return await doc.save();
}

export async function movePage(bytes: Uint8Array, fromIndex: number, toIndex: number): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes);
  const newDoc = await PDFDocument.create();
  const indices = doc.getPageIndices();
  
  const copied = await newDoc.copyPages(doc, indices);
  const [moved] = copied.splice(fromIndex, 1);
  copied.splice(toIndex, 0, moved);
  
  for (const p of copied) {
    newDoc.addPage(p);
  }
  return await newDoc.save();
}

export async function insertPdfBytes(bytes: Uint8Array, insertBytes: Uint8Array, afterIndex: number): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes);
  const insertDoc = await PDFDocument.load(insertBytes);
  const copied = await doc.copyPages(insertDoc, insertDoc.getPageIndices());
  copied.forEach((p, i) => doc.insertPage(afterIndex + 1 + i, p));
  return await doc.save();
}

export async function appendMergePdfs(bytes: Uint8Array, appendBytesList: Uint8Array[]): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes);
  for (const appendBytes of appendBytesList) {
    const appendDoc = await PDFDocument.load(appendBytes);
    const copied = await doc.copyPages(appendDoc, appendDoc.getPageIndices());
    copied.forEach(p => doc.addPage(p));
  }
  return await doc.save();
}

export async function extractPages(bytes: Uint8Array, startPage: number, endPage: number): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes);
  const newDoc = await PDFDocument.create();
  
  const indices = Array.from({ length: endPage - startPage + 1 }, (_, i) => startPage + i);
  // Ensure valid indices
  const validIndices = indices.filter(i => i >= 0 && i < doc.getPageCount());
  
  const copied = await newDoc.copyPages(doc, validIndices);
  copied.forEach(p => newDoc.addPage(p));
  return await newDoc.save();
}
