import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRef,
  PDFString,
  StandardFonts,
  type PDFFont,
} from 'pdf-lib';
import type { Annotation } from './pdf-engine';

type Point = { x: number; y: number };
type VisualType = 'pen' | 'signature' | 'highlight' | 'stamp';
type VisualAnnotation = Annotation & { type: VisualType };
type Rect = { x: number; y: number; width: number; height: number };

const OWNER_PREFIX = 'DocManager:';
const OWNER_ID = 'replit-dropbox-document-manager';
const OWNER_VERSION = 2;
const LEGACY_OWNER_VERSION = 1;

function pdfDate(now = new Date()) {
  const part = (value: number) => String(value).padStart(2, '0');
  return `D:${now.getUTCFullYear()}${part(now.getUTCMonth() + 1)}${part(
    now.getUTCDate(),
  )}${part(now.getUTCHours())}${part(now.getUTCMinutes())}${part(
    now.getUTCSeconds(),
  )}Z`;
}

function colorToRgb(color = '#000000') {
  const normalized = /^#[0-9a-f]{6}$/i.test(color) ? color.slice(1) : '000000';
  return [
    Number.parseInt(normalized.slice(0, 2), 16) / 255,
    Number.parseInt(normalized.slice(2, 4), 16) / 255,
    Number.parseInt(normalized.slice(4, 6), 16) / 255,
  ] as const;
}

function rgbToHex(values: number[]) {
  return `#${values
    .slice(0, 3)
    .map(value =>
      Math.round(Math.max(0, Math.min(1, value)) * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}

function number(value: number) {
  return Number.isFinite(value) ? value : 0;
}

function commandNumber(value: number) {
  const rounded = Math.round(number(value) * 1000) / 1000;
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

function parseRef(value?: string) {
  if (!value) return null;
  let match = /^(\d+)\s+(\d+)\s+R$/.exec(value);
  if (match) return PDFRef.of(Number(match[1]), Number(match[2]));
  match = /^(\d+)R(?:(\d+))?$/.exec(value);
  return match ? PDFRef.of(Number(match[1]), Number(match[2] ?? 0)) : null;
}

function getText(dictionary: PDFDict, key: string) {
  return dictionary
    .lookupMaybe(PDFName.of(key), PDFString, PDFHexString)
    ?.decodeText();
}

function getNumber(dictionary: PDFDict, key: string) {
  return dictionary.lookupMaybe(PDFName.of(key), PDFNumber)?.asNumber();
}

function getNumbers(array?: PDFArray) {
  if (!array) return [];
  const values: number[] = [];
  for (let index = 0; index < array.size(); index += 1) {
    const value = array.lookupMaybe(index, PDFNumber);
    if (!value) return [];
    values.push(value.asNumber());
  }
  return values;
}

function pointsBounds(points: Point[], padding = 0): Rect {
  const xs = points.map(point => point.x);
  const ys = points.map(point => point.y);
  const left = Math.min(...xs) - padding;
  const bottom = Math.min(...ys) - padding;
  const right = Math.max(...xs) + padding;
  const top = Math.max(...ys) + padding;
  return {
    x: left,
    y: bottom,
    width: Math.max(0.01, right - left),
    height: Math.max(0.01, top - bottom),
  };
}

function rectArray(document: PDFDocument, rect: Rect) {
  return document.context.obj([
    rect.x,
    rect.y,
    rect.x + rect.width,
    rect.y + rect.height,
  ]);
}

function appearanceResources(
  document: PDFDocument,
  opacity: number,
  multiply = false,
) {
  return document.context.obj({
    ExtGState: {
      GS0: {
        Type: 'ExtGState',
        CA: opacity,
        ca: opacity,
        ...(multiply ? { BM: 'Multiply' } : {}),
      },
    },
  });
}

function buildInkAppearance(
  document: PDFDocument,
  points: Point[],
  rect: Rect,
  color: readonly number[],
  width: number,
  opacity: number,
) {
  const [first, ...rest] = points;
  const commands = [
    'q',
    '/GS0 gs',
    `${commandNumber(color[0])} ${commandNumber(color[1])} ${commandNumber(
      color[2],
    )} RG`,
    `${commandNumber(width)} w`,
    '1 J',
    '1 j',
    `${commandNumber(first.x - rect.x)} ${commandNumber(
      first.y - rect.y,
    )} m`,
    ...rest.map(
      point =>
        `${commandNumber(point.x - rect.x)} ${commandNumber(
          point.y - rect.y,
        )} l`,
    ),
    'S',
    'Q',
  ];
  const stream = document.context.flateStream(commands.join('\n'), {
    Type: 'XObject',
    Subtype: 'Form',
    FormType: 1,
    BBox: [0, 0, rect.width, rect.height],
    Resources: appearanceResources(document, opacity),
  });
  return document.context.register(stream);
}

function buildHighlightAppearance(
  document: PDFDocument,
  quads: Point[][],
  rect: Rect,
  color: readonly number[],
  opacity: number,
) {
  const commands = [
    'q',
    '/GS0 gs',
    `${commandNumber(color[0])} ${commandNumber(color[1])} ${commandNumber(
      color[2],
    )} rg`,
  ];
  for (const quad of quads) {
    if (quad.length !== 4) continue;
    commands.push(
      `${commandNumber(quad[0].x - rect.x)} ${commandNumber(
        quad[0].y - rect.y,
      )} m`,
      ...quad.slice(1).map(
        point =>
          `${commandNumber(point.x - rect.x)} ${commandNumber(
            point.y - rect.y,
          )} l`,
      ),
      'h',
      'f',
    );
  }
  commands.push('Q');
  const stream = document.context.flateStream(commands.join('\n'), {
    Type: 'XObject',
    Subtype: 'Form',
    FormType: 1,
    BBox: [0, 0, rect.width, rect.height],
    Resources: appearanceResources(document, opacity, true),
  });
  return document.context.register(stream);
}

function stampLabel(annotation: VisualAnnotation) {
  return annotation.stampType ?? annotation.text ?? 'NEEDS REVIEW';
}

function stampColor(annotation: VisualAnnotation) {
  if (annotation.color) return annotation.color;
  if (stampLabel(annotation) === 'COMPLETED') return '#008000';
  if (stampLabel(annotation) === 'APPROVED') return '#0000cc';
  return '#cc0000';
}

function stampRect(annotation: VisualAnnotation): Rect | null {
  if (annotation.pdfRect) return annotation.pdfRect;
  if (annotation.x === undefined || annotation.y === undefined) return null;
  const size = Math.max(6, annotation.size ?? 24);
  return {
    x: annotation.x,
    y: annotation.y,
    width: Math.max(size * 4, stampLabel(annotation).length * size * 0.65 + 10),
    height: size * 1.5,
  };
}

function buildStampAppearance(
  document: PDFDocument,
  font: PDFFont,
  annotation: VisualAnnotation,
  rect: Rect,
  color: readonly number[],
  opacity: number,
) {
  const label = stampLabel(annotation);
  const requestedSize = Math.max(6, annotation.size ?? 24);
  const size = Math.min(
    requestedSize,
    Math.max(6, (rect.width - 10) / Math.max(1, label.length * 0.6)),
    Math.max(6, rect.height - 10),
  );
  const textWidth = font.widthOfTextAtSize(label, size);
  const x = Math.max(5, (rect.width - textWidth) / 2);
  const y = Math.max(4, (rect.height - size) / 2);
  const rgb = `${commandNumber(color[0])} ${commandNumber(
    color[1],
  )} ${commandNumber(color[2])}`;
  const commands = [
    'q',
    '/GS0 gs',
    `${rgb} RG`,
    '2 w',
    `1 1 ${commandNumber(Math.max(0, rect.width - 2))} ${commandNumber(
      Math.max(0, rect.height - 2),
    )} re S`,
    'BT',
    `/Helv ${commandNumber(size)} Tf`,
    `${rgb} rg`,
    `1 0 0 1 ${commandNumber(x)} ${commandNumber(y)} Tm`,
    `${font.encodeText(label)} Tj`,
    'ET',
    'Q',
  ];
  const resources = appearanceResources(document, opacity);
  resources.set(
    PDFName.of('Font'),
    document.context.obj({ Helv: font.ref }),
  );
  const stream = document.context.flateStream(commands.join('\n'), {
    Type: 'XObject',
    Subtype: 'Form',
    FormType: 1,
    BBox: [0, 0, rect.width, rect.height],
    Resources: resources,
  });
  return document.context.register(stream);
}

function lineQuad(points: Point[], width: number): Point[] {
  const start = points[0];
  const end = points[points.length - 1];
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const length = Math.hypot(dx, dy) || 1;
  const offsetX = (-dy / length) * width * 0.5;
  const offsetY = (dx / length) * width * 0.5;
  return [
    { x: start.x + offsetX, y: start.y + offsetY },
    { x: end.x + offsetX, y: end.y + offsetY },
    { x: end.x - offsetX, y: end.y - offsetY },
    { x: start.x - offsetX, y: start.y - offsetY },
  ];
}

function highlightQuads(annotation: VisualAnnotation, width: number) {
  const quads = annotation.quads
    ?.map(quad => quad.pdfPoints)
    .filter((points): points is [Point, Point, Point, Point] => points.length === 4);
  if (quads?.length) return quads.map(points => [...points]);
  if (!annotation.pdfPoints || annotation.pdfPoints.length < 2) return [];
  if (annotation.pdfPoints.length === 4) return [[...annotation.pdfPoints]];
  return [lineQuad(annotation.pdfPoints, width)];
}

function removeRefFromPages(document: PDFDocument, ref: PDFRef) {
  for (const page of document.getPages()) {
    const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!annots) continue;
    for (let index = annots.size() - 1; index >= 0; index -= 1) {
      const item = annots.get(index);
      if (item instanceof PDFRef && item.toString() === ref.toString()) {
        annots.remove(index);
      }
    }
  }
}

function removeRefFromOtherPages(
  document: PDFDocument,
  ref: PDFRef,
  retainedPageIndex: number,
) {
  document.getPages().forEach((page, pageIndex) => {
    if (pageIndex === retainedPageIndex) return;
    const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!annots) return;
    for (let index = annots.size() - 1; index >= 0; index -= 1) {
      const item = annots.get(index);
      if (item instanceof PDFRef && item.toString() === ref.toString()) {
        annots.remove(index);
      }
    }
  });
}

function ensurePageAnnots(document: PDFDocument, pageIndex: number) {
  const page = document.getPage(pageIndex);
  let annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  if (!annots) {
    annots = document.context.obj([]);
    page.node.set(PDFName.of('Annots'), annots);
  }
  return annots;
}

function hasRef(annots: PDFArray, ref: PDFRef) {
  for (let index = 0; index < annots.size(); index += 1) {
    const item = annots.get(index);
    if (item instanceof PDFRef && item.toString() === ref.toString()) return true;
  }
  return false;
}

export async function applyEditableVisualAnnotations(
  document: PDFDocument,
  annotations: Annotation[],
) {
  const visuals = annotations.filter(
    (annotation): annotation is VisualAnnotation =>
      annotation.type === 'pen' ||
      annotation.type === 'signature' ||
      annotation.type === 'highlight' ||
      annotation.type === 'stamp',
  );
  const needsStampFont = visuals.some(
    annotation =>
      annotation.type === 'stamp' &&
      annotation.source !== 'pdf' &&
      !annotation.deleted,
  );
  const stampFont = needsStampFont
    ? await document.embedFont(StandardFonts.HelveticaBold)
    : undefined;

  for (const annotation of visuals) {
    const existingRef = parseRef(annotation.pdfObjectRef);
    if (annotation.deleted) {
      if (existingRef) {
        removeRefFromPages(document, existingRef);
        document.context.delete(existingRef);
      }
      continue;
    }
    if (annotation.source === 'pdf') continue;
    if (annotation.pageIndex < 0 || annotation.pageIndex >= document.getPageCount()) {
      continue;
    }

    const opacity = Math.max(0, Math.min(1, annotation.opacity ?? 1));
    const width = Math.max(
      0.1,
      annotation.width ?? (annotation.type === 'highlight' ? 14 : 2),
    );
    const color = colorToRgb(
      annotation.type === 'stamp'
        ? stampColor(annotation)
        : annotation.color ??
            (annotation.type === 'highlight' ? '#00d9dc' : '#000000'),
    );
    let subtype: 'Ink' | 'Highlight' | 'Stamp';
    let rect: Rect;
    let appearanceRef: PDFRef;
    let inkPoints: Point[] | undefined;
    let quads: Point[][] | undefined;

    if (annotation.type === 'pen' || annotation.type === 'signature') {
      inkPoints = annotation.pdfPoints;
      if (!inkPoints || inkPoints.length < 2) continue;
      rect = pointsBounds(inkPoints, width * 0.5);
      subtype = 'Ink';
      appearanceRef = buildInkAppearance(
        document,
        inkPoints,
        rect,
        color,
        width,
        opacity,
      );
    } else if (annotation.type === 'highlight') {
      quads = highlightQuads(annotation, width);
      if (!quads.length) continue;
      rect = pointsBounds(quads.flat());
      subtype = 'Highlight';
      appearanceRef = buildHighlightAppearance(
        document,
        quads,
        rect,
        color,
        opacity,
      );
    } else {
      const resolvedRect = stampRect(annotation);
      if (!resolvedRect || !stampFont) continue;
      rect = resolvedRect;
      subtype = 'Stamp';
      appearanceRef = buildStampAppearance(
        document,
        stampFont,
        annotation,
        rect,
        color,
        opacity,
      );
    }

    const existing = existingRef
      ? document.context.lookupMaybe(existingRef, PDFDict)
      : undefined;
    const dictionary = existing?.clone(document.context) ?? document.context.obj({});
    dictionary.set(PDFName.of('Type'), PDFName.of('Annot'));
    dictionary.set(PDFName.of('Subtype'), PDFName.of(subtype));
    dictionary.set(PDFName.of('Rect'), rectArray(document, rect));
    dictionary.set(PDFName.of('F'), PDFNumber.of(4));
    dictionary.set(PDFName.of('NM'), PDFHexString.fromText(annotation.id));
    dictionary.set(PDFName.of('DMId'), PDFHexString.fromText(annotation.id));
    dictionary.set(
      PDFName.of('T'),
      PDFString.of(`${OWNER_PREFIX}${annotation.type}`),
    );
    dictionary.set(
      PDFName.of('Subj'),
      PDFString.of(`${OWNER_PREFIX}${annotation.type}`),
    );
    dictionary.set(PDFName.of('DMType'), PDFString.of(annotation.type));
    dictionary.set(PDFName.of('DMOwner'), PDFString.of(OWNER_ID));
    dictionary.set(PDFName.of('DMVersion'), PDFNumber.of(OWNER_VERSION));
    dictionary.set(PDFName.of('M'), PDFString.of(pdfDate()));
    dictionary.set(PDFName.of('C'), document.context.obj([...color]));
    dictionary.set(PDFName.of('CA'), PDFNumber.of(opacity));
    dictionary.set(
      PDFName.of('Border'),
      document.context.obj([0, 0, subtype === 'Highlight' ? 0 : width]),
    );
    dictionary.set(
      PDFName.of('BS'),
      document.context.obj({
        Type: 'Border',
        W: subtype === 'Highlight' ? width : width,
        S: 'S',
      }),
    );
    dictionary.set(
      PDFName.of('AP'),
      document.context.obj({ N: appearanceRef }),
    );

    if (inkPoints) {
      dictionary.set(
        PDFName.of('InkList'),
        document.context.obj([
          inkPoints.flatMap(point => [point.x, point.y]),
        ]),
      );
      dictionary.delete(PDFName.of('QuadPoints'));
      dictionary.delete(PDFName.of('Contents'));
    } else if (quads) {
      dictionary.set(
        PDFName.of('QuadPoints'),
        document.context.obj(
          quads.flatMap(quad =>
            [quad[3], quad[2], quad[0], quad[1]].flatMap(point => [
              point.x,
              point.y,
            ]),
          ),
        ),
      );
      dictionary.delete(PDFName.of('InkList'));
      dictionary.delete(PDFName.of('Contents'));
    } else {
      dictionary.set(
        PDFName.of('Contents'),
        PDFHexString.fromText(stampLabel(annotation)),
      );
      dictionary.set(PDFName.of('Name'), PDFName.of('Stamp'));
      dictionary.delete(PDFName.of('InkList'));
      dictionary.delete(PDFName.of('QuadPoints'));
    }

    const pageAnnots = ensurePageAnnots(document, annotation.pageIndex);
    if (existingRef) {
      document.context.assign(existingRef, dictionary);
      removeRefFromOtherPages(document, existingRef, annotation.pageIndex);
      if (!hasRef(pageAnnots, existingRef)) pageAnnots.push(existingRef);
    } else {
      pageAnnots.push(document.context.register(dictionary));
    }
  }
}

function readRect(dictionary: PDFDict): Rect | null {
  const values = getNumbers(
    dictionary.lookupMaybe(PDFName.of('Rect'), PDFArray),
  );
  if (values.length !== 4) return null;
  const [left, bottom, right, top] = values;
  return {
    x: Math.min(left, right),
    y: Math.min(bottom, top),
    width: Math.abs(right - left),
    height: Math.abs(top - bottom),
  };
}

function readWidth(dictionary: PDFDict, fallback: number) {
  const borderStyle = dictionary.lookupMaybe(PDFName.of('BS'), PDFDict);
  const styleWidth = borderStyle
    ?.lookupMaybe(PDFName.of('W'), PDFNumber)
    ?.asNumber();
  if (styleWidth !== undefined) return styleWidth;
  const border = getNumbers(
    dictionary.lookupMaybe(PDFName.of('Border'), PDFArray),
  );
  return border.length >= 3 ? border[2] : fallback;
}

function readColor(dictionary: PDFDict) {
  const color = getNumbers(dictionary.lookupMaybe(PDFName.of('C'), PDFArray));
  return rgbToHex(color.length >= 3 ? color : [0, 0, 0]);
}

function ownedType(
  dictionary: PDFDict,
): { type: VisualType; version: number } | null {
  const owner = getText(dictionary, 'DMOwner');
  const version = getNumber(dictionary, 'DMVersion');
  const ownerMarker =
    [getText(dictionary, 'T'), getText(dictionary, 'Subj')].find(value =>
      value?.startsWith(OWNER_PREFIX),
    ) ?? null;
  if (
    owner !== OWNER_ID ||
    (version !== LEGACY_OWNER_VERSION && version !== OWNER_VERSION) ||
    !ownerMarker
  ) {
    return null;
  }
  const marker = getText(dictionary, 'DMType');
  const type =
    marker === 'pen' ||
    marker === 'signature' ||
    marker === 'highlight' ||
    marker === 'stamp'
    ? marker
    : null;
  return type ? { type, version } : null;
}

export async function readEditableVisualAnnotations(
  bytes: Uint8Array,
): Promise<Annotation[]> {
  const document = await PDFDocument.load(bytes);
  const annotations: Annotation[] = [];

  document.getPages().forEach((page, pageIndex) => {
    const pageAnnots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!pageAnnots) return;
    for (let index = 0; index < pageAnnots.size(); index += 1) {
      const object = pageAnnots.get(index);
      if (!(object instanceof PDFRef)) continue;
      const dictionary = document.context.lookupMaybe(object, PDFDict);
      if (!dictionary) continue;
      const ownership = ownedType(dictionary);
      if (!ownership) continue;
      const { type, version } = ownership;
      const subtype = dictionary
        .lookupMaybe(PDFName.of('Subtype'), PDFName)
        ?.decodeText();
      if (
        (type === 'highlight' && subtype !== 'Highlight') ||
        ((type === 'pen' || type === 'signature') && subtype !== 'Ink') ||
        (type === 'stamp' && subtype !== 'Stamp')
      ) {
        continue;
      }
      const id = getText(dictionary, 'NM') ?? getText(dictionary, 'DMId');
      const pdfRect = readRect(dictionary);
      if (!id || !pdfRect) continue;
      const opacity = getNumber(dictionary, 'CA') ?? 1;
      const base = {
        id,
        pageIndex,
        color: readColor(dictionary),
        opacity,
        source: 'pdf' as const,
        pdfObjectRef: object.toString(),
      };

      if (type === 'pen' || type === 'signature') {
        const inkList = dictionary.lookupMaybe(PDFName.of('InkList'), PDFArray);
        const stroke = inkList?.lookupMaybe(0, PDFArray);
        const values = getNumbers(stroke);
        if (values.length < 4 || values.length % 2 !== 0) continue;
        const pdfPoints: Point[] = [];
        for (let pointIndex = 0; pointIndex < values.length; pointIndex += 2) {
          pdfPoints.push({
            x: values[pointIndex],
            y: values[pointIndex + 1],
          });
        }
        annotations.push({
          ...base,
          type,
          width: readWidth(dictionary, 2),
          pdfPoints,
        });
      } else if (type === 'highlight') {
        const values = getNumbers(
          dictionary.lookupMaybe(PDFName.of('QuadPoints'), PDFArray),
        );
        if (values.length < 8 || values.length % 8 !== 0) continue;
        const quads = [];
        for (let offset = 0; offset < values.length; offset += 8) {
          const serialized = [
            { x: values[offset], y: values[offset + 1] },
            { x: values[offset + 2], y: values[offset + 3] },
            { x: values[offset + 4], y: values[offset + 5] },
            { x: values[offset + 6], y: values[offset + 7] },
          ] as const;
          // v2 follows the PDF standard: top-left, top-right, bottom-left,
          // bottom-right. The unreleased v1 writer used bottom-left,
          // bottom-right, top-left, top-right; keep reading it so recovered
          // or locally saved work remains editable.
          const pdfPoints: [Point, Point, Point, Point] =
            version === LEGACY_OWNER_VERSION
              ? [
                  serialized[0],
                  serialized[1],
                  serialized[3],
                  serialized[2],
                ]
              : [
                  serialized[2],
                  serialized[3],
                  serialized[1],
                  serialized[0],
                ];
          quads.push({ points: pdfPoints, pdfPoints });
        }
        annotations.push({
          ...base,
          type,
          width: readWidth(dictionary, 14),
          quads,
        });
      } else {
        const contents = getText(dictionary, 'Contents') ?? 'NEEDS REVIEW';
        const stampType =
          contents === 'COMPLETED' ||
          contents === 'APPROVED' ||
          contents === 'NEEDS REVIEW'
            ? contents
            : undefined;
        annotations.push({
          ...base,
          type,
          text: contents,
          stampType,
          pdfRect,
          x: pdfRect.x,
          y: pdfRect.y,
          size: Math.max(6, pdfRect.height - 10),
          width: readWidth(dictionary, 2),
        });
      }
    }
  });

  return annotations;
}