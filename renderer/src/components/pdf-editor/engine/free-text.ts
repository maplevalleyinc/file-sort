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
import type * as pdfjsLib from 'pdfjs-dist';

export type PdfRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type EditableTextAnnotation = {
  id: string;
  pageIndex: number;
  type: 'text';
  text?: string;
  color?: string;
  size?: number;
  pdfRect?: PdfRect;
  textMode?: 'flowing' | 'box';
  alignment?: 0 | 1 | 2;
  lineHeight?: number;
  padding?: number;
  source?: 'pdf' | 'buffered';
  pdfObjectRef?: string;
  deleted?: boolean;
};

const OWNER_ID = 'replit-dropbox-document-manager';
const OWNER_VERSION = 1;

function colorToRgb(color = '#000000') {
  const normalized = /^#[0-9a-f]{6}$/i.test(color) ? color.slice(1) : '000000';
  return {
    r: Number.parseInt(normalized.slice(0, 2), 16) / 255,
    g: Number.parseInt(normalized.slice(2, 4), 16) / 255,
    b: Number.parseInt(normalized.slice(4, 6), 16) / 255,
  };
}

function rgbToHex(color: Uint8ClampedArray | number[] | null | undefined) {
  if (!color || color.length < 3) return '#000000';
  return `#${Array.from(color.slice(0, 3))
    .map(value => Math.max(0, Math.min(255, value)).toString(16).padStart(2, '0'))
    .join('')}`;
}

function pdfDate(now = new Date()) {
  const part = (value: number) => String(value).padStart(2, '0');
  return `D:${now.getUTCFullYear()}${part(now.getUTCMonth() + 1)}${part(
    now.getUTCDate(),
  )}${part(now.getUTCHours())}${part(now.getUTCMinutes())}${part(
    now.getUTCSeconds(),
  )}Z`;
}

function parsePdfJsRef(value?: string) {
  if (!value) return null;
  const match = /^(\d+)R(?:(\d+))?$/.exec(value);
  if (!match) return null;
  return PDFRef.of(Number(match[1]), Number(match[2] ?? 0));
}

export function isPdfFreeTextSupported(text: string) {
  return /^[\n\r\u0020-\u007e]*$/.test(text);
}

function wrapText(
  font: PDFFont,
  text: string,
  fontSize: number,
  maximumWidth: number,
) {
  const lines: string[] = [];
  for (const paragraph of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (paragraph.length === 0) {
      lines.push('');
      continue;
    }
    let line = '';
    for (const word of paragraph.split(/(\s+)/).filter(Boolean)) {
      const candidate = line + word;
      if (
        line.length === 0 ||
        font.widthOfTextAtSize(candidate, fontSize) <= maximumWidth
      ) {
        line = candidate;
        continue;
      }
      lines.push(line.trimEnd());
      line = word.trimStart();
      if (
        font.widthOfTextAtSize(line, fontSize) <=
        maximumWidth
      ) {
        continue;
      }
      let fragment = '';
      for (const character of Array.from(line)) {
        const next = fragment + character;
        if (
          fragment &&
          font.widthOfTextAtSize(next, fontSize) > maximumWidth
        ) {
          lines.push(fragment);
          fragment = character;
        } else {
          fragment = next;
        }
      }
      line = fragment;
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

function buildAppearanceStream(
  document: PDFDocument,
  font: PDFFont,
  annotation: EditableTextAnnotation,
) {
  const rect = annotation.pdfRect!;
  const fontSize = Math.max(6, annotation.size ?? 14);
  const padding = Math.max(0, annotation.padding ?? 4);
  const lineHeight = Math.max(fontSize, annotation.lineHeight ?? fontSize * 1.2);
  const maximumWidth = Math.max(1, rect.width - padding * 2);
  const maximumLines = Math.max(
    1,
    Math.floor((rect.height - padding * 2) / lineHeight),
  );
  if (!isPdfFreeTextSupported(annotation.text ?? '')) {
    throw new Error(
      'PDF text currently supports standard keyboard characters only. Remove emoji or non-Latin characters before saving.',
    );
  }
  const wrappedLines = wrapText(
    font,
    annotation.text ?? '',
    fontSize,
    maximumWidth,
  );
  if (wrappedLines.length > maximumLines) {
    throw new Error(
      'Text does not fit inside its text area. Shorten the text or resize the text box before saving.',
    );
  }
  const lines = wrappedLines;
  const { r, g, b } = colorToRgb(annotation.color);
  const commands = [
    'q',
    `0 0 ${rect.width.toFixed(3)} ${rect.height.toFixed(3)} re W n`,
    'BT',
    `/Helv ${fontSize.toFixed(3)} Tf`,
    `${r.toFixed(4)} ${g.toFixed(4)} ${b.toFixed(4)} rg`,
  ];
  lines.forEach((line, index) => {
    const lineWidth = font.widthOfTextAtSize(line, fontSize);
    const x =
      annotation.alignment === 1
        ? Math.max(padding, (rect.width - lineWidth) / 2)
        : annotation.alignment === 2
          ? Math.max(padding, rect.width - padding - lineWidth)
          : padding;
    const y = Math.max(
      padding,
      rect.height - padding - fontSize - index * lineHeight,
    );
    commands.push(
      `1 0 0 1 ${x.toFixed(3)} ${y.toFixed(3)} Tm`,
      `${font.encodeText(line)} Tj`,
    );
  });
  commands.push('ET', 'Q');

  const stream = document.context.flateStream(commands.join('\n'), {
    Type: 'XObject',
    Subtype: 'Form',
    FormType: 1,
    BBox: [0, 0, rect.width, rect.height],
    Resources: {
      Font: {
        Helv: font.ref,
      },
    },
  });
  return document.context.register(stream);
}

function removeAnnotationRef(document: PDFDocument, ref: PDFRef) {
  for (const page of document.getPages()) {
    const pageAnnots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!pageAnnots) continue;
    for (let index = pageAnnots.size() - 1; index >= 0; index -= 1) {
      const item = pageAnnots.get(index);
      if (item instanceof PDFRef && item.toString() === ref.toString()) {
        pageAnnots.remove(index);
      }
    }
  }
  document.context.delete(ref);
}

export async function applyEditableTextAnnotations(
  document: PDFDocument,
  annotations: EditableTextAnnotation[],
) {
  if (annotations.length === 0) return;
  const font = await document.embedFont(StandardFonts.Helvetica);

  for (const annotation of annotations) {
    if (annotation.source === 'pdf' && !annotation.deleted) continue;
    const page = document.getPage(annotation.pageIndex);
    if (!page) continue;
    let pageAnnots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!pageAnnots) {
      pageAnnots = document.context.obj([]);
      page.node.set(PDFName.of('Annots'), pageAnnots);
    }
    const existingRef = parsePdfJsRef(annotation.pdfObjectRef);
    if (annotation.deleted || !annotation.text?.length) {
      if (existingRef) removeAnnotationRef(document, existingRef);
      continue;
    }
    if (!annotation.pdfRect) continue;

    const rect = annotation.pdfRect;
    const fontSize = Math.max(6, annotation.size ?? 14);
    const { r, g, b } = colorToRgb(annotation.color);
    const appearanceRef = buildAppearanceStream(document, font, annotation);
    const existing = existingRef
      ? document.context.lookupMaybe(existingRef, PDFDict)
      : undefined;
    const dictionary = existing?.clone(document.context) ?? document.context.obj({});
    dictionary.set(PDFName.of('Type'), PDFName.of('Annot'));
    dictionary.set(PDFName.of('Subtype'), PDFName.of('FreeText'));
    dictionary.set(
      PDFName.of('Rect'),
      document.context.obj([
        rect.x,
        rect.y,
        rect.x + rect.width,
        rect.y + rect.height,
      ]),
    );
    dictionary.set(
      PDFName.of('Contents'),
      PDFHexString.fromText(annotation.text),
    );
    dictionary.set(
      PDFName.of('DA'),
      PDFString.of(
        `/Helv ${fontSize.toFixed(3)} Tf ${r.toFixed(4)} ${g.toFixed(
          4,
        )} ${b.toFixed(4)} rg`,
      ),
    );
    dictionary.set(PDFName.of('Q'), PDFNumber.of(annotation.alignment ?? 0));
    dictionary.set(PDFName.of('F'), PDFNumber.of(4));
    dictionary.set(
      PDFName.of('NM'),
      PDFString.of(annotation.id.replace(/^pdf-freetext:/, '')),
    );
    dictionary.set(PDFName.of('T'), PDFString.of('DocManager:text'));
    dictionary.set(PDFName.of('DMOwner'), PDFString.of(OWNER_ID));
    dictionary.set(PDFName.of('DMVersion'), PDFNumber.of(OWNER_VERSION));
    dictionary.set(PDFName.of('DMType'), PDFString.of('text'));
    dictionary.set(
      PDFName.of('DMId'),
      PDFString.of(annotation.id.replace(/^pdf-freetext:/, '')),
    );
    dictionary.set(PDFName.of('M'), PDFString.of(pdfDate()));
    dictionary.set(PDFName.of('IT'), PDFName.of('FreeTextTypeWriter'));
    dictionary.set(
      PDFName.of('C'),
      document.context.obj([r, g, b]),
    );
    dictionary.set(
      PDFName.of('Border'),
      document.context.obj([0, 0, 0]),
    );
    dictionary.set(
      PDFName.of('AP'),
      document.context.obj({ N: appearanceRef }),
    );

    if (existingRef) {
      document.context.assign(existingRef, dictionary);
    } else {
      pageAnnots.push(document.context.register(dictionary));
    }
  }
}

export async function readEditableTextAnnotations(
  proxy: pdfjsLib.PDFDocumentProxy,
  bytes: Uint8Array,
): Promise<EditableTextAnnotation[]> {
  const document = await PDFDocument.load(bytes);
  const ownedRefs = new Set<string>();
  for (const page of document.getPages()) {
    const pageAnnots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!pageAnnots) continue;
    for (let index = 0; index < pageAnnots.size(); index += 1) {
      const object = pageAnnots.get(index);
      if (!(object instanceof PDFRef)) continue;
      const dictionary = document.context.lookupMaybe(object, PDFDict);
      if (!dictionary) continue;
      const subtype = dictionary
        .lookupMaybe(PDFName.of('Subtype'), PDFName)
        ?.decodeText();
      if (subtype !== 'FreeText') continue;
      const owner = dictionary
        .lookupMaybe(PDFName.of('DMOwner'), PDFString, PDFHexString)
        ?.decodeText();
      const version = dictionary
        .lookupMaybe(PDFName.of('DMVersion'), PDFNumber)
        ?.asNumber();
      const type = dictionary
        .lookupMaybe(PDFName.of('DMType'), PDFString, PDFHexString)
        ?.decodeText();
      const title = dictionary
        .lookupMaybe(PDFName.of('T'), PDFString, PDFHexString)
        ?.decodeText();
      const intent = dictionary
        .lookupMaybe(PDFName.of('IT'), PDFName)
        ?.decodeText();
      const isStrictOwner =
        owner === OWNER_ID && version === OWNER_VERSION && type === 'text';
      const isLegacyOwner =
        title === 'DocManager' && intent === 'FreeTextTypeWriter';
      if (!isStrictOwner && !isLegacyOwner) continue;
      ownedRefs.add(
        `${object.objectNumber}R${
          object.generationNumber === 0 ? '' : object.generationNumber
        }`,
      );
    }
  }
  const annotations: EditableTextAnnotation[] = [];
  for (let pageIndex = 0; pageIndex < proxy.numPages; pageIndex += 1) {
    const page = await proxy.getPage(pageIndex + 1);
    const pageAnnotations = await page.getAnnotations({ intent: 'display' });
    for (const value of pageAnnotations) {
      const annotation = value as {
        id?: string;
        subtype?: string;
        rect?: number[];
        contentsObj?: { str?: string };
        defaultAppearanceData?: {
          fontSize?: number;
          fontColor?: Uint8ClampedArray;
        };
        textAlignment?: number | null;
        color?: Uint8ClampedArray;
      };
      if (
        annotation.subtype !== 'FreeText' ||
        !annotation.id ||
        !ownedRefs.has(annotation.id) ||
        !annotation.rect ||
        annotation.rect.length !== 4
      ) {
        continue;
      }
      const [left, bottom, right, top] = annotation.rect;
      annotations.push({
        id: `pdf-freetext:${annotation.id}`,
        pageIndex,
        type: 'text',
        text: annotation.contentsObj?.str ?? '',
        color: rgbToHex(
          annotation.defaultAppearanceData?.fontColor ?? annotation.color,
        ),
        size: annotation.defaultAppearanceData?.fontSize ?? 14,
        pdfRect: {
          x: Math.min(left, right),
          y: Math.min(bottom, top),
          width: Math.abs(right - left),
          height: Math.abs(top - bottom),
        },
        textMode: 'box',
        alignment:
          annotation.textAlignment === 1 || annotation.textAlignment === 2
            ? annotation.textAlignment
            : 0,
        lineHeight:
          (annotation.defaultAppearanceData?.fontSize ?? 14) * 1.2,
        padding: 4,
        source: 'pdf',
        pdfObjectRef: annotation.id,
      });
    }
  }
  return annotations;
}