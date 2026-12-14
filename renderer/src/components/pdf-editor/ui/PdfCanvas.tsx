import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type * as pdfjsLib from 'pdfjs-dist';
import { usePinchZoom, type ZoomCommitAnchor } from './usePinchZoom';
import { TextLayer, XfaLayer } from '../engine/pdfjs';
import { PdfEditorContextType } from '../types';
import './pdf-xfa.css';
import {
  Annotation,
  getPageTextHighlightSegments,
  HighlightQuad,
  Point,
  TextHighlightSegment,
} from '../engine/pdf-engine';
import { EditableTextBox } from './EditableTextBox';
import { EditableVisualAnnotation } from './EditableVisualAnnotation';

let annotationIdCounter = 0;
function getNextId() {
  return `ann_${Date.now()}_${annotationIdCounter++}`;
}

function isRenderingCancelledException(error: unknown) {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    error.name === 'RenderingCancelledException'
  );
}

type CommittedRender = {
  generation: number;
  pdfProxy: pdfjsLib.PDFDocumentProxy;
  pageIndex: number;
  scale: number;
  viewport: pdfjsLib.PageViewport;
};

type PreparedTextSegment = {
  segment: TextHighlightSegment;
  center: Point;
  baseline: Point;
  normal: Point;
  halfWidth: number;
  halfHeight: number;
};

type PreparedTextRow = {
  segments: PreparedTextSegment[];
  center: Point;
  baseline: Point;
  normal: Point;
  height: number;
};

function measureTextLayerAdvanceFractions(
  textLayer: pdfjsLib.TextLayer,
): number[][] {
  return textLayer.textDivs.map((div, itemIndex) => {
    const text = textLayer.textContentItemsStr[itemIndex] ?? '';
    const characters = Array.from(text);
    const textNode = div.firstChild;
    if (!(textNode instanceof Text) || characters.length === 0) return [];

    const transform = new DOMMatrixReadOnly(
      getComputedStyle(div).transform === 'none'
        ? undefined
        : getComputedStyle(div).transform,
    );
    const baselineLength = Math.hypot(transform.a, transform.b);
    const baseline =
      baselineLength > 0
        ? {
            x: transform.a / baselineLength,
            y: transform.b / baselineLength,
          }
        : { x: 1, y: 0 };
    const range = document.createRange();
    const codeUnitBoundaries = [0];
    for (const character of characters) {
      codeUnitBoundaries.push(
        codeUnitBoundaries[codeUnitBoundaries.length - 1] +
          character.length,
      );
    }
    const projectedBoundaries = codeUnitBoundaries.map(codeUnitOffset => {
      range.setStart(textNode, codeUnitOffset);
      range.collapse(true);
      const rect = range.getClientRects()[0] ?? range.getBoundingClientRect();
      return (
        (rect.left + rect.width / 2) * baseline.x +
        (rect.top + rect.height / 2) * baseline.y
      );
    });
    const direction =
      projectedBoundaries[projectedBoundaries.length - 1] >=
      projectedBoundaries[0]
        ? 1
        : -1;
    const boundaries = projectedBoundaries.map(
      boundary => boundary * direction,
    );
    const first = boundaries[0];
    const span = boundaries[boundaries.length - 1] - first;
    if (span <= 0.001) return [];
    return boundaries.slice(1).map(boundary =>
      Math.max(0, Math.min(1, (boundary - first) / span)),
    );
  });
}

function PdfPageCanvas({
  pageIndex,
  ctx,
  pdfProxy,
  scrollContainerRef,
  isVisible,
  estimatedSize,
}: {
  pageIndex: number;
  ctx: PdfEditorContextType;
  pdfProxy: pdfjsLib.PDFDocumentProxy | null;
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  isVisible: boolean;
  estimatedSize: { width: number; height: number };
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const xfaLayerRef = useRef<HTMLDivElement>(null);
  const textGeometryLayerRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [committedRender, setCommittedRender] = useState<CommittedRender | null>(null);
  const [textHighlightSegments, setTextHighlightSegments] = useState<TextHighlightSegment[]>([]);
  const [selectedTextId, setSelectedTextId] = useState<string | null>(null);
  const [selectedVisualId, setSelectedVisualId] = useState<string | null>(null);
  const renderGenerationRef = useRef(0);
  const renderWorkRef = useRef<Promise<void>>(Promise.resolve());
  const activeRenderTaskRef = useRef<{
    generation: number;
    task: pdfjsLib.RenderTask;
  } | null>(null);

  // Drawing state
  const [isDrawing, setIsDrawing] = useState(false);
  const [currentPoints, setCurrentPoints] = useState<Point[]>([]);
  const currentPointsRef = useRef<Point[]>([]);
  const autoScrollFrameRef = useRef<number | null>(null);
  const autoScrollPointerRef = useRef<{ clientX: number; clientY: number } | null>(
    null,
  );

  useEffect(() => {
    const generation = ++renderGenerationRef.current;
    const previousWork = renderWorkRef.current;

    setCommittedRender(null);
    setTextHighlightSegments([]);
    xfaLayerRef.current?.replaceChildren();
    textGeometryLayerRef.current?.replaceChildren();
    setCurrentPoints([]);
    currentPointsRef.current = [];

    const render = async () => {
      if (!isVisible) {
        const canvas = canvasRef.current;
        if (canvas) {
          canvas.width = 0;
          canvas.height = 0;
          canvas.style.removeProperty('width');
          canvas.style.removeProperty('height');
        }
        return;
      }
      // A PDF.js canvas cannot be used by two RenderTasks concurrently. The
      // previous effect's cleanup cancels its task; serializing here also
      // guarantees that cancellation has settled before this render starts.
      await previousWork;
      if (
        generation !== renderGenerationRef.current ||
        !pdfProxy ||
        !canvasRef.current
      ) {
        return;
      }

      const page = await pdfProxy.getPage(pageIndex + 1);
      if (generation !== renderGenerationRef.current || !canvasRef.current) return;

      const canvas = canvasRef.current;
      const viewport = page.getViewport({ scale: ctx.scale });
      // Keep the page's layout size in CSS pixels, but render the PDF into a
      // higher-density backing buffer. Previously the backing buffer matched
      // CSS pixels 1:1, so browsers stretched it on Retina/HiDPI displays and
      // fine text looked soft compared with native desktop PDF viewers.
      // Supersample beyond the screen's native density so fine PDF text and
      // line work remain crisp after browser canvas compositing. Limit both
      // the density and total backing-buffer area to avoid exhausting memory
      // on large pages or at deep zoom.
      const deviceScale = window.devicePixelRatio || 1;
      const maxScaleForArea = Math.sqrt(
        20_000_000 / Math.max(1, viewport.width * viewport.height),
      );
      const outputScale = Math.max(
        1,
        Math.min(4, deviceScale * 1.5, maxScaleForArea),
      );
      canvas.width = Math.floor(viewport.width * outputScale);
      canvas.height = Math.floor(viewport.height * outputScale);
      canvas.style.width = `${viewport.width}px`;
      canvas.style.height = `${viewport.height}px`;

      const canvasContext = canvas.getContext('2d');
      if (!canvasContext) throw new Error('Could not get 2d context');

      const task = page.render({
        canvasContext,
        viewport,
        canvas,
        transform:
          outputScale === 1
            ? undefined
            : [outputScale, 0, 0, outputScale, 0, 0],
      });
      activeRenderTaskRef.current = { generation, task };

      try {
        const xfaHtmlPromise = page.isPureXfa ? page.getXfa() : null;
        await task.promise;
        if (generation !== renderGenerationRef.current) return;

        const xfaLayer = xfaLayerRef.current;
        if (xfaLayer) {
          xfaLayer.replaceChildren();
          if (xfaHtmlPromise) {
            const xfaHtml = await xfaHtmlPromise;
            if (
              xfaHtml &&
              generation === renderGenerationRef.current &&
              xfaLayerRef.current === xfaLayer
            ) {
              XfaLayer.render({
                viewport: viewport.clone({ dontFlip: true }),
                div: xfaLayer,
                xfaHtml,
                annotationStorage: pdfProxy.annotationStorage,
                linkService: {
                  addLinkAttributes(
                    link: HTMLAnchorElement,
                    url: string,
                    newWindow: boolean,
                  ) {
                    link.href = url;
                    link.rel = 'noopener noreferrer';
                    if (newWindow) link.target = '_blank';
                  },
                } as never,
                intent: 'display',
              });
            }
          }
        }
        setCommittedRender({
          generation,
          pdfProxy,
          pageIndex: pageIndex,
          scale: ctx.scale,
          viewport,
        });
        void (async () => {
          if (page.isPureXfa) return [] as TextHighlightSegment[];
          const textContent = await page.getTextContent({
            includeMarkedContent: true,
            disableNormalization: true,
          });
          if (generation !== renderGenerationRef.current) return [];
          const textContainer = textGeometryLayerRef.current;
          if (!textContainer) return [];
          textContainer.replaceChildren();
          textContainer.style.setProperty(
            '--total-scale-factor',
            String(ctx.scale),
          );
          const textLayer = new TextLayer({
            textContentSource: textContent,
            container: textContainer,
            viewport,
          });
          await textLayer.render();
          if (generation !== renderGenerationRef.current) {
            textLayer.cancel();
            return [];
          }
          const advanceFractions =
            measureTextLayerAdvanceFractions(textLayer);
          return getPageTextHighlightSegments(
            page,
            textContent,
            advanceFractions,
          );
        })()
          .then(segments => {
            if (generation === renderGenerationRef.current) {
              setTextHighlightSegments(segments);
            }
          })
          .catch(error => {
            if (generation === renderGenerationRef.current) {
              console.warn(
                'Text highlighting is unavailable for this PDF page',
                error,
              );
              setTextHighlightSegments([]);
            }
          });
      } catch (error) {
        if (!isRenderingCancelledException(error)) throw error;
      } finally {
        if (activeRenderTaskRef.current?.task === task) {
          activeRenderTaskRef.current = null;
        }
      }
    };

    const work = render().catch(error => {
      // Cancellation is expected during navigation/zoom. Any other PDF.js or
      // canvas failure must remain visible to diagnostics.
      console.error('Failed to render PDF page', error);
    });
    renderWorkRef.current = work;

    return () => {
      if (renderGenerationRef.current === generation) {
        renderGenerationRef.current += 1;
      }
      const activeTask = activeRenderTaskRef.current;
      if (activeTask?.generation === generation) {
        activeTask.task.cancel();
        // The queued successor awaits `work`; attach a handler here as well so
        // unmount still explicitly observes cancellation completion.
        void activeTask.task.promise.catch(error => {
          if (!isRenderingCancelledException(error)) {
            console.error('PDF render failed while cancelling', error);
          }
        });
      }
    };
  }, [pdfProxy, pageIndex, ctx.scale, isVisible]);

  const [pageViewport, setPageViewport] = useState<pdfjsLib.PageViewport | null>(null);

  useEffect(() => {
    if (!pdfProxy || !isVisible) {
      setPageViewport(null);
      return;
    }
    let active = true;
    pdfProxy.getPage(pageIndex + 1).then(page => {
      if (active) setPageViewport(page.getViewport({ scale: ctx.scale }));
    }).catch(() => {});
    return () => { active = false; };
  }, [pdfProxy, pageIndex, ctx.scale, isVisible]);

  const renderIsCurrent =
    committedRender?.pdfProxy === pdfProxy &&
    committedRender.pageIndex === pageIndex &&
    committedRender.scale === ctx.scale &&
    committedRender.generation === renderGenerationRef.current;
  const viewport = pageViewport; // Use the pre-fetched viewport for sizing and interactions

  const getPointerPoint = (e: React.PointerEvent | React.MouseEvent): Point | null => {
    return getPointFromClient(e.clientX, e.clientY);
  };

  const getPointFromClient = (clientX: number, clientY: number): Point | null => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect || !viewport || rect.width === 0 || rect.height === 0) return null;
    return {
      // Divide by the viewport's OWN scale (not ctx.scale): right after a
      // zoom commit the box is already sized for the new scale while this
      // viewport state still trails at the old one, and mixing the two would
      // map taps to the wrong PDF coordinates.
      x: ((clientX - rect.left) * (viewport.width / viewport.scale)) / rect.width,
      y: ((clientY - rect.top) * (viewport.height / viewport.scale)) / rect.height,
    };
  };

  const setDrawingPoints = (points: Point[]) => {
    currentPointsRef.current = points;
    setCurrentPoints(points);
  };

  const stopAutoScroll = () => {
    if (autoScrollFrameRef.current !== null) {
      cancelAnimationFrame(autoScrollFrameRef.current);
      autoScrollFrameRef.current = null;
    }
    autoScrollPointerRef.current = null;
  };

  const runAutoScroll = () => {
    const container = scrollContainerRef.current || containerRef.current;
    const pointer = autoScrollPointerRef.current;
    if (!container || !pointer) {
      autoScrollFrameRef.current = null;
      return;
    }

    const rect = container.getBoundingClientRect();
    const edgeSize = Math.min(72, Math.max(40, rect.height * 0.12));
    let speed = 0;
    if (pointer.clientY > rect.bottom - edgeSize) {
      const proximity = Math.min(
        1,
        (pointer.clientY - (rect.bottom - edgeSize)) / edgeSize,
      );
      speed = 3 + proximity * 15;
    } else if (pointer.clientY < rect.top + edgeSize) {
      const proximity = Math.min(
        1,
        (rect.top + edgeSize - pointer.clientY) / edgeSize,
      );
      speed = -(3 + proximity * 15);
    }

    if (speed !== 0) {
      const previousScrollTop = container.scrollTop;
      container.scrollTop += speed;
      if (container.scrollTop !== previousScrollTop) {
        const point = getPointFromClient(pointer.clientX, pointer.clientY);
        const points = currentPointsRef.current;
        if (point && points.length > 0) {
          setDrawingPoints(
            ctx.activeTool === 'highlight' ||
              ctx.activeTool === 'area-highlight'
              ? [points[0], point]
              : [...points, point],
          );
        }
      }
    }

    autoScrollFrameRef.current = requestAnimationFrame(runAutoScroll);
  };

  useEffect(() => stopAutoScroll, []);


  const textRows = useMemo<PreparedTextRow[]>(() => {
    const rows: PreparedTextRow[] = [];
    for (const segment of textHighlightSegments) {
      const [bottomStart, bottomEnd, topEnd, topStart] =
        segment.quad.points;
      const baselineVector = {
        x: bottomEnd.x - bottomStart.x,
        y: bottomEnd.y - bottomStart.y,
      };
      const normalVector = {
        x: topStart.x - bottomStart.x,
        y: topStart.y - bottomStart.y,
      };
      const width = Math.hypot(baselineVector.x, baselineVector.y);
      const height = Math.hypot(normalVector.x, normalVector.y);
      if (width < 0.001 || height < 0.001) continue;

      const prepared: PreparedTextSegment = {
        segment,
        center: {
          x:
            (bottomStart.x + bottomEnd.x + topEnd.x + topStart.x) / 4,
          y:
            (bottomStart.y + bottomEnd.y + topEnd.y + topStart.y) / 4,
        },
        baseline: {
          x: baselineVector.x / width,
          y: baselineVector.y / width,
        },
        normal: {
          x: normalVector.x / height,
          y: normalVector.y / height,
        },
        halfWidth: width / 2,
        halfHeight: height / 2,
      };

      let row = rows.find(candidate => {
        const parallel =
          candidate.baseline.x * prepared.baseline.x +
          candidate.baseline.y * prepared.baseline.y;
        if (parallel < 0.97) return false;
        const normalDistance = Math.abs(
          (prepared.center.x - candidate.center.x) * candidate.normal.x +
          (prepared.center.y - candidate.center.y) * candidate.normal.y,
        );
        // Superscript/subscript fractions and mixed embedded fonts can sit on
        // slightly different baselines while still belonging to one visible
        // table row.
        return normalDistance <= Math.max(candidate.height, height) * 0.75;
      });

      if (!row) {
        row = {
          segments: [],
          center: prepared.center,
          baseline: prepared.baseline,
          normal: prepared.normal,
          height,
        };
        rows.push(row);
      }
      row.segments.push(prepared);
      const count = row.segments.length;
      row.center = {
        x: row.center.x + (prepared.center.x - row.center.x) / count,
        y: row.center.y + (prepared.center.y - row.center.y) / count,
      };
      row.height = Math.max(row.height, height);
    }

    for (const row of rows) {
      row.segments.sort(
        (left, right) =>
          left.center.x * row.baseline.x +
          left.center.y * row.baseline.y -
          (right.center.x * row.baseline.x +
            right.center.y * row.baseline.y),
      );
    }
    rows.sort((left, right) => {
      const mostlyHorizontal =
        Math.abs(left.baseline.x) >= Math.abs(left.baseline.y);
      return mostlyHorizontal
        ? left.center.y - right.center.y || left.center.x - right.center.x
        : left.center.x - right.center.x || left.center.y - right.center.y;
    });
    return rows;
  }, [textHighlightSegments]);

  const findNearestTextSegment = (point: Point) => {
    let best:
      | {
          rowIndex: number;
          segmentIndex: number;
          score: number;
        }
      | undefined;

    for (let rowIndex = 0; rowIndex < textRows.length; rowIndex += 1) {
      const row = textRows[rowIndex];
      const rowNormalDistance = Math.abs(
        (point.x - row.center.x) * row.normal.x +
        (point.y - row.center.y) * row.normal.y,
      );
      const rowGap = Math.max(0, rowNormalDistance - row.height / 2);
      // Forgiving normal-axis hit target: about one glyph height on either
      // side of the printed row, regardless of page/text rotation.
      if (rowGap > Math.max(8, row.height * 1.1)) continue;

      for (
        let segmentIndex = 0;
        segmentIndex < row.segments.length;
        segmentIndex += 1
      ) {
        const prepared = row.segments[segmentIndex];
        const relativeX = point.x - prepared.center.x;
        const relativeY = point.y - prepared.center.y;
        const alongBaseline = Math.abs(
          relativeX * prepared.baseline.x +
            relativeY * prepared.baseline.y,
        );
        const horizontalGap = Math.max(
          0,
          alongBaseline - prepared.halfWidth,
        );
        if (horizontalGap > Math.max(24, row.height * 2)) continue;

        const score = rowGap * 8 + horizontalGap;
        if (!best || score < best.score) {
          best = { rowIndex, segmentIndex, score };
        }
      }
    }

    return best;
  };

  const buildTextHighlightQuads = (
    start: Point,
    end: Point,
  ): HighlightQuad[] => {
    const startHit = findNearestTextSegment(start);
    const endHit = findNearestTextSegment(end);
    if (!startHit || !endHit) return [];

    if (!viewport) return [];

    const mergeRowSegments = (
      row: PreparedTextRow,
      selected: PreparedTextSegment[],
    ): HighlightQuad | null => {
      let firstVisible = 0;
      while (
        firstVisible < selected.length &&
        selected[firstVisible].segment.isWhitespace
      ) {
        firstVisible += 1;
      }
      let lastVisible = selected.length - 1;
      while (
        lastVisible >= firstVisible &&
        selected[lastVisible].segment.isWhitespace
      ) {
        lastVisible -= 1;
      }
      const visibleRange = selected.slice(firstVisible, lastVisible + 1);
      if (visibleRange.length === 0) return null;

      let minimumAlong = Number.POSITIVE_INFINITY;
      let maximumAlong = Number.NEGATIVE_INFINITY;
      let minimumNormal = Number.POSITIVE_INFINITY;
      let maximumNormal = Number.NEGATIVE_INFINITY;
      for (const prepared of visibleRange) {
        for (const point of prepared.segment.quad.points) {
          const along =
            point.x * row.baseline.x + point.y * row.baseline.y;
          const normal = point.x * row.normal.x + point.y * row.normal.y;
          minimumAlong = Math.min(minimumAlong, along);
          maximumAlong = Math.max(maximumAlong, along);
          minimumNormal = Math.min(minimumNormal, normal);
          maximumNormal = Math.max(maximumNormal, normal);
        }
      }

      const fromAxes = (along: number, normal: number): Point => ({
        x: row.baseline.x * along + row.normal.x * normal,
        y: row.baseline.y * along + row.normal.y * normal,
      });
      const points: HighlightQuad['points'] = [
        fromAxes(minimumAlong, minimumNormal),
        fromAxes(maximumAlong, minimumNormal),
        fromAxes(maximumAlong, maximumNormal),
        fromAxes(minimumAlong, maximumNormal),
      ];
      const polygonPoints = [
        points[3],
        points[2],
        points[1],
        points[0],
      ] as HighlightQuad['points'];
      const pdfPoints = polygonPoints.map(point => {
        const [x, y] = viewport.convertToPdfPoint(
          point.x * ctx.scale,
          point.y * ctx.scale,
        );
        return { x, y };
      }) as HighlightQuad['pdfPoints'];
      return { points: polygonPoints, pdfPoints };
    };

    if (startHit.rowIndex === endHit.rowIndex) {
      const row = textRows[startHit.rowIndex];
      const first = Math.min(startHit.segmentIndex, endHit.segmentIndex);
      const last = Math.max(startHit.segmentIndex, endHit.segmentIndex);
      const merged = mergeRowSegments(
        row,
        row.segments.slice(first, last + 1),
      );
      return merged ? [merged] : [];
    }

    const firstHit =
      startHit.rowIndex < endHit.rowIndex ? startHit : endHit;
    const lastHit =
      startHit.rowIndex < endHit.rowIndex ? endHit : startHit;
    const referenceBaseline = textRows[firstHit.rowIndex].baseline;
    const getSegmentRange = (prepared: PreparedTextSegment) => {
      const projections = prepared.segment.quad.points.map(
        point =>
          point.x * referenceBaseline.x + point.y * referenceBaseline.y,
      );
      return {
        minimum: Math.min(...projections),
        maximum: Math.max(...projections),
      };
    };
    const startRange = getSegmentRange(
      textRows[startHit.rowIndex].segments[startHit.segmentIndex],
    );
    const endRange = getSegmentRange(
      textRows[endHit.rowIndex].segments[endHit.segmentIndex],
    );
    const startProjection =
      start.x * referenceBaseline.x + start.y * referenceBaseline.y;
    const endProjection =
      end.x * referenceBaseline.x + end.y * referenceBaseline.y;
    const selectionCorridor = {
      minimum: Math.min(
        startProjection,
        endProjection,
        startRange.minimum,
        endRange.minimum,
      ),
      maximum: Math.max(
        startProjection,
        endProjection,
        startRange.maximum,
        endRange.maximum,
      ),
    };
    const quads: HighlightQuad[] = [];
    for (
      let rowIndex = firstHit.rowIndex;
      rowIndex <= lastHit.rowIndex;
      rowIndex += 1
    ) {
      const row = textRows[rowIndex];
      const selected = row.segments.filter(prepared => {
        const range = getSegmentRange(prepared);
        return (
          range.maximum >= selectionCorridor.minimum &&
          range.minimum <= selectionCorridor.maximum
        );
      });
      const merged = mergeRowSegments(row, selected);
      if (merged) quads.push(merged);
    }
    return quads;
  };

  // Handle drawing events
  const handlePointerDown = (e: React.PointerEvent) => {
    if (
      ctx.mode !== 'edit' ||
      ctx.isSaving ||
      ctx.isApplying ||
      (
        ctx.activeTool !== 'pen' &&
        ctx.activeTool !== 'highlight' &&
        ctx.activeTool !== 'area-highlight' &&
        ctx.activeTool !== 'signature'
      )
    ) return;

    const point = getPointerPoint(e);
    if (!point) return;

    setDrawingPoints([point]);
    setIsDrawing(true);
    if (
      ctx.activeTool === 'highlight' ||
      ctx.activeTool === 'area-highlight'
    ) {
      autoScrollPointerRef.current = {
        clientX: e.clientX,
        clientY: e.clientY,
      };
      if (autoScrollFrameRef.current === null) {
        autoScrollFrameRef.current = requestAnimationFrame(runAutoScroll);
      }
    }
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!isDrawing) return;
    if (autoScrollPointerRef.current) {
      autoScrollPointerRef.current = {
        clientX: e.clientX,
        clientY: e.clientY,
      };
    }
    const point = getPointerPoint(e);
    if (!point) return;
    const points = currentPointsRef.current;
    if (points.length === 0) return;
    setDrawingPoints(
      ctx.activeTool === 'highlight'
        ? [points[0], point]
        : ctx.activeTool === 'area-highlight'
          ? [points[0], point]
        : [...points, point],
    );
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (!isDrawing) return;
    stopAutoScroll();
    setIsDrawing(false);
    e.currentTarget.releasePointerCapture(e.pointerId);

    const endPoint = getPointerPoint(e);
    const points =
      (
        ctx.activeTool === 'highlight' ||
        ctx.activeTool === 'area-highlight'
      ) &&
      endPoint &&
      currentPointsRef.current.length > 0
        ? ctx.activeTool === 'highlight'
          ? [currentPointsRef.current[0], endPoint]
          : [currentPointsRef.current[0], endPoint]
        : currentPointsRef.current;

    if (ctx.activeTool === 'highlight' && points.length > 1) {
      const [start, end] = points;
      const distance = Math.hypot(end.x - start.x, end.y - start.y);
      const quads = buildTextHighlightQuads(start, end);
      if (distance >= 1.5 && quads.length > 0) {
        const id = getNextId();
        ctx.addAnnotation({
          id,
          pageIndex: pageIndex,
          type: 'highlight',
          quads,
          color: ctx.highlightColor,
          opacity: ctx.highlightOpacity,
        });
        setSelectedVisualId(id);
        setSelectedTextId(null);
        ctx.setActiveTool('select');
      }
      setDrawingPoints([]);
      return;
    }

    if (
      ctx.activeTool === 'area-highlight' &&
      points.length > 1 &&
      viewport
    ) {
      const [start, end] = points;
      const left = Math.min(start.x, end.x);
      const right = Math.max(start.x, end.x);
      const top = Math.min(start.y, end.y);
      const bottom = Math.max(start.y, end.y);
      if (right - left >= 1.5 && bottom - top >= 1.5) {
        const areaPoints: HighlightQuad['points'] = [
          { x: left, y: top },
          { x: right, y: top },
          { x: right, y: bottom },
          { x: left, y: bottom },
        ];
        const pdfPoints = areaPoints.map(point => {
          const [x, y] = viewport.convertToPdfPoint(
            point.x * ctx.scale,
            point.y * ctx.scale,
          );
          return { x, y };
        }) as HighlightQuad['pdfPoints'];
        const id = getNextId();
        ctx.addAnnotation({
          id,
          pageIndex: pageIndex,
          type: 'highlight',
          quads: [{ points: areaPoints, pdfPoints }],
          color: ctx.highlightColor,
          opacity: ctx.highlightOpacity,
        });
        setSelectedVisualId(id);
        setSelectedTextId(null);
        ctx.setActiveTool('select');
      }
      setDrawingPoints([]);
      return;
    }
    const strokeDistance =
      points.length > 1
        ? Math.hypot(
            points[points.length - 1].x - points[0].x,
            points[points.length - 1].y - points[0].y,
          )
        : 0;

    if (points.length > 1 && strokeDistance >= 1.5) {
      let color = '#ef4444';
      let width = 2;
      if (ctx.activeTool === 'signature') { color = '#000000'; width = 3; }
      if (!viewport) return;
      const ann: Annotation = {
        id: getNextId(),
        pageIndex: pageIndex,
        type: ctx.activeTool as 'pen' | 'signature',
        points,
        pdfPoints: points.map(point => {
          const [x, y] = viewport.convertToPdfPoint(
            point.x * ctx.scale,
            point.y * ctx.scale,
          );
          return { x, y };
        }),
        color,
        width,
      };
      ctx.addAnnotation(ann);
    }
    setDrawingPoints([]);
  };

  const cancelDrawing = () => {
    stopAutoScroll();
    setIsDrawing(false);
    setDrawingPoints([]);
  };


  const annotationContainsPoint = (annotation: Annotation, point: Point) => {
    if (!viewport || annotation.deleted) return false;
    let geometry: Point[] = [];
    if (annotation.quads?.length) {
      geometry = annotation.quads.flatMap(quad => quad.pdfPoints);
    } else if (annotation.pdfPoints?.length) {
      geometry = annotation.pdfPoints;
    } else if (annotation.pdfRect) {
      const { x, y, width, height } = annotation.pdfRect;
      geometry = [
        { x, y },
        { x: x + width, y },
        { x: x + width, y: y + height },
        { x, y: y + height },
      ];
    } else if (annotation.points?.length) {
      const xs = annotation.points.map(value => value.x);
      const ys = annotation.points.map(value => value.y);
      const padding = Math.max(8, (annotation.width ?? 2) * 2);
      return (
        point.x >= Math.min(...xs) - padding &&
        point.x <= Math.max(...xs) + padding &&
        point.y >= Math.min(...ys) - padding &&
        point.y <= Math.max(...ys) + padding
      );
    }
    if (geometry.length === 0) return false;
    const display = geometry.map(value => {
      const [x, y] = viewport.convertToViewportPoint(value.x, value.y);
      return { x: x / ctx.scale, y: y / ctx.scale };
    });
    const xs = display.map(value => value.x);
    const ys = display.map(value => value.y);
    const padding =
      annotation.type === 'text' || annotation.type === 'stamp'
        ? 2
        : Math.max(8, (annotation.width ?? 2) * 2);
    return (
      point.x >= Math.min(...xs) - padding &&
      point.x <= Math.max(...xs) + padding &&
      point.y >= Math.min(...ys) - padding &&
      point.y <= Math.max(...ys) + padding
    );
  };

  const handleClick = (e: React.MouseEvent) => {
    if (ctx.mode !== 'edit' || ctx.isSaving || ctx.isApplying) return;
    const point = getPointerPoint(e);
    if (!point) return;
    const { x, y } = point;

    if (ctx.activeTool === 'text') {
      if (!viewport) return;
      // convertToPdfPoint expects coordinates in THIS viewport's pixel space;
      // use its own scale so placement stays correct while the viewport state
      // trails a just-committed zoom.
      const displayLeft = x * viewport.scale;
      const displayTop = y * viewport.scale;
      const displayRight = displayLeft + 240 * viewport.scale;
      const displayBottom = displayTop + 80 * viewport.scale;
      const corners = [
        viewport.convertToPdfPoint(displayLeft, displayTop),
        viewport.convertToPdfPoint(displayRight, displayTop),
        viewport.convertToPdfPoint(displayRight, displayBottom),
        viewport.convertToPdfPoint(displayLeft, displayBottom),
      ];
      const xs = corners.map(([pdfX]) => pdfX);
      const ys = corners.map(([, pdfY]) => pdfY);
      const id = crypto.randomUUID();
      const ann: Annotation = {
        id,
        pageIndex: pageIndex,
        type: 'text',
        text: '',
        color: '#000000',
        size: 14,
        lineHeight: 16.8,
        padding: 4,
        textMode: 'box',
        source: 'buffered',
        pdfRect: {
          x: Math.min(...xs),
          y: Math.min(...ys),
          width: Math.abs(Math.max(...xs) - Math.min(...xs)),
          height: Math.abs(Math.max(...ys) - Math.min(...ys)),
        },
      };
      ctx.addAnnotation(ann);
      setSelectedTextId(id);
      setSelectedVisualId(null);
      ctx.setActiveTool('select');
    } else if (ctx.activeTool === 'stamp') {
      if (!viewport) return;
      const text = ctx.stampPreset;
      // Same as the text branch: convert through the viewport's own scale.
      const left = (x - 5) * viewport.scale;
      const top = (y - 29) * viewport.scale;
      const right = left + (text.length * 15 + 10) * viewport.scale;
      const bottom = top + 34 * viewport.scale;
      const corners = [
        viewport.convertToPdfPoint(left, top),
        viewport.convertToPdfPoint(right, top),
        viewport.convertToPdfPoint(right, bottom),
        viewport.convertToPdfPoint(left, bottom),
      ];
      const xs = corners.map(([pdfX]) => pdfX);
      const ys = corners.map(([, pdfY]) => pdfY);
      const id = getNextId();
      const ann: Annotation = {
        id,
        pageIndex: pageIndex,
        type: 'stamp',
        stampType: ctx.stampPreset,
        x: x,
        y: y,
        pdfRect: {
          x: Math.min(...xs),
          y: Math.min(...ys),
          width: Math.max(...xs) - Math.min(...xs),
          height: Math.max(...ys) - Math.min(...ys),
        },
      };
      ctx.addAnnotation(ann);
      setSelectedVisualId(id);
      setSelectedTextId(null);
      ctx.setActiveTool('select');
    } else if (ctx.activeTool === 'select') {
      const selected = [...ctx.annotations]
        .reverse()
        .find(
          annotation =>
            annotation.pageIndex === pageIndex &&
            annotationContainsPoint(annotation, point),
        );
      setSelectedTextId(selected?.type === 'text' ? selected.id : null);
      setSelectedVisualId(
        selected && selected.type !== 'text' ? selected.id : null,
      );
    }
  };

  const pageAnnotations = renderIsCurrent
    ? ctx.annotations.filter(a => a.pageIndex === pageIndex)
    : [];

  const getDisplayPoints = (annotation: Annotation) => {
    if (viewport && annotation.pdfPoints?.length) {
      return annotation.pdfPoints.map(point => {
        const [x, y] = viewport.convertToViewportPoint(point.x, point.y);
        return { x, y };
      });
    }
    return (annotation.points ?? []).map(point => ({
      x: point.x * ctx.scale,
      y: point.y * ctx.scale,
    }));
  };

  const getSvgPath = (annotation: Annotation) => {
    const points = getDisplayPoints(annotation);
    if (points.length === 0) return '';
    const start = points[0];
    return `M ${start.x} ${start.y} ` +
      points.slice(1).map(point => `L ${point.x} ${point.y}`).join(' ');
  };

  const getQuadPoints = (quad: HighlightQuad) =>
    viewport
      ? quad.pdfPoints
          .map(point => {
            const [x, y] = viewport.convertToViewportPoint(point.x, point.y);
            return `${x},${y}`;
          })
          .join(' ')
      : quad.points
          .map(point => `${point.x * ctx.scale},${point.y * ctx.scale}`)
          .join(' ');
  const activeTextHighlightQuads =
    isDrawing &&
    ctx.activeTool === 'highlight' &&
    currentPoints.length > 1
      ? buildTextHighlightQuads(currentPoints[0], currentPoints[1])
      : [];

  // Native touch scrolling must stay available whenever no drawing tool is
  // armed; only pen/highlight/signature strokes need the browser to hand the
  // touch stream to our pointer handlers instead of scrolling.
  const isDrawingToolActive =
    ctx.mode === 'edit' &&
    !ctx.isSaving &&
    !ctx.isApplying &&
    (
      ctx.activeTool === 'pen' ||
      ctx.activeTool === 'highlight' ||
      ctx.activeTool === 'area-highlight' ||
      ctx.activeTool === 'signature'
    );

  return (
    <div
      className="flex items-start justify-center relative"
      ref={containerRef}
    >
      <div
        className={`relative bg-white shadow-md ring-1 ring-black/10 ${
          isDrawingToolActive ? 'touch-none' : 'touch-auto'
        }`}
        style={{
          // Size the box from the page's base dimensions at the CURRENT
          // scale: the viewport state refreshes async after a zoom commit,
          // and a stale-width box would break pinch scroll anchoring.
          width: viewport
            ? (viewport.width / viewport.scale) * ctx.scale
            : estimatedSize.width,
          height: viewport
            ? (viewport.height / viewport.scale) * ctx.scale
            : estimatedSize.height,
          cursor: ctx.activeTool === 'pan' ? 'grab' : 
                 (
                   ctx.activeTool === 'pen' ||
                   ctx.activeTool === 'area-highlight'
                 ) ? 'crosshair' :
                 ctx.activeTool === 'highlight' ? 'text' :
                 ctx.activeTool === 'text' ? 'text' : 'default'
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={cancelDrawing}
        onLostPointerCapture={cancelDrawing}
        onClick={handleClick}
      >
        <canvas ref={canvasRef} className="block w-full h-full" />
        <div ref={xfaLayerRef} aria-hidden="true" />
        <div
          ref={textGeometryLayerRef}
          className="pdf-text-geometry-layer"
          aria-hidden="true"
        />
        
        <svg className="absolute inset-0 w-full h-full pointer-events-none">
          {pageAnnotations.map(ann => {
            if (ann.type !== 'text' && ann.source === 'pdf') return null;
            if (ann.type === 'pen' || ann.type === 'highlight' || ann.type === 'signature') {
              if (ann.type === 'highlight' && ann.quads?.length) {
                return (
                  <g
                    key={ann.id}
                    style={{
                      opacity: ann.opacity ?? 0.48,
                      mixBlendMode: 'multiply',
                    }}
                  >
                    {ann.quads.map((quad, index) => (
                      <polygon
                        key={index}
                        points={getQuadPoints(quad)}
                        fill={ann.color || '#00d9dc'}
                      />
                    ))}
                  </g>
                );
              }
              if (!ann.points && !ann.pdfPoints) return null;
              return (
                <path 
                  key={ann.id}
                  d={getSvgPath(ann)}
                  stroke={ann.color}
                  strokeWidth={(ann.width || 2) * ctx.scale}
                  fill="none"
                  strokeLinecap={ann.type === 'highlight' ? 'butt' : 'round'}
                  strokeLinejoin={ann.type === 'highlight' ? 'bevel' : 'round'}
                  style={
                    ann.type === 'highlight'
                      ? {
                          opacity: ann.opacity ?? 0.48,
                          mixBlendMode: 'multiply',
                        }
                      : {}
                  }
                />
              );
            }
            if (ann.type === 'text') return null;
            if (ann.type === 'stamp') {
              const text = ann.stampType || 'STAMP';
              const color =
                ann.color ||
                (text === 'COMPLETED'
                  ? '#008000'
                  : text === 'APPROVED'
                    ? '#0000cc'
                    : '#cc0000');
              if (ann.pdfRect && viewport) {
                const { x, y, width, height } = ann.pdfRect;
                const [x1, y1] = viewport.convertToViewportPoint(x, y);
                const [x2, y2] = viewport.convertToViewportPoint(
                  x + width,
                  y + height,
                );
                const left = Math.min(x1, x2);
                const top = Math.min(y1, y2);
                const displayWidth = Math.abs(x2 - x1);
                const displayHeight = Math.abs(y2 - y1);
                return (
                  <g key={ann.id}>
                    <rect
                      x={left}
                      y={top}
                      width={displayWidth}
                      height={displayHeight}
                      stroke={color}
                      strokeWidth="2"
                      fill="none"
                    />
                    <text
                      x={left + 5 * ctx.scale}
                      y={top + Math.min(displayHeight - 5, 25 * ctx.scale)}
                      fill={color}
                      fontSize={Math.min(24 * ctx.scale, displayHeight * 0.7)}
                      fontFamily="sans-serif"
                    >
                      {text}
                    </text>
                  </g>
                );
              }
              return (
                <g key={ann.id} transform={`translate(${(ann.x || 0) * ctx.scale}, ${(ann.y || 0) * ctx.scale})`}>
                  <rect x="-5" y="-29" width={text.length * 15 + 10} height="34" stroke={color} strokeWidth="2" fill="none" />
                  <text fill={color} fontSize={24 * ctx.scale} fontFamily="sans-serif">
                    {text}
                  </text>
                </g>
              );
            }
            return null;
          })}
          
          {/* Active drawing stroke */}
          {activeTextHighlightQuads.length > 0 && (
            <g
              style={{
                opacity: ctx.highlightOpacity,
                mixBlendMode: 'multiply',
              }}
            >
              {activeTextHighlightQuads.map((quad, index) => (
                <polygon
                  key={index}
                  points={getQuadPoints(quad)}
                  fill={ctx.highlightColor}
                />
              ))}
            </g>
          )}
          {isDrawing &&
            ctx.activeTool === 'area-highlight' &&
            currentPoints.length > 1 && (
              <rect
                x={Math.min(currentPoints[0].x, currentPoints[1].x) * ctx.scale}
                y={Math.min(currentPoints[0].y, currentPoints[1].y) * ctx.scale}
                width={Math.abs(currentPoints[1].x - currentPoints[0].x) * ctx.scale}
                height={Math.abs(currentPoints[1].y - currentPoints[0].y) * ctx.scale}
                fill={ctx.highlightColor}
                style={{
                  opacity: ctx.highlightOpacity,
                  mixBlendMode: 'multiply',
                }}
              />
            )}
          {isDrawing &&
            ctx.activeTool !== 'highlight' &&
            ctx.activeTool !== 'area-highlight' &&
            currentPoints.length > 0 && (
            <path 
              d={getSvgPath({
                id: 'active-drawing',
                pageIndex: pageIndex,
                type:
                  ctx.activeTool === 'signature' ? 'signature' : 'pen',
                points: currentPoints,
              })}
              stroke={ctx.activeTool === 'signature' ? '#000000' : '#ef4444'}
              strokeWidth={
                (ctx.activeTool === 'signature'
                    ? 3
                    : 2) * ctx.scale
              }
              fill="none"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}
        </svg>

        {viewport &&
          pageAnnotations
            .filter(
              annotation =>
                annotation.type === 'text' &&
                !annotation.deleted &&
                annotation.pdfRect,
            )
            .map(annotation => (
              <EditableTextBox
                key={annotation.id}
                annotation={annotation}
                viewport={viewport}
                ctx={ctx}
                selected={selectedTextId === annotation.id}
                onSelect={() => {
                  setSelectedTextId(annotation.id);
                  setSelectedVisualId(null);
                }}
              />
            ))}

        {viewport &&
          pageAnnotations
            .filter(
              annotation =>
                annotation.type !== 'text' &&
                !annotation.deleted &&
                (annotation.pdfPoints?.length ||
                  annotation.quads?.length ||
                  annotation.pdfRect),
            )
            .map(annotation => (
              <EditableVisualAnnotation
                key={`editor-${annotation.id}`}
                annotation={annotation}
                viewport={viewport}
                ctx={ctx}
                selected={selectedVisualId === annotation.id}
                onSelect={() => {
                  setSelectedVisualId(annotation.id);
                  setSelectedTextId(null);
                }}
              />
            ))}

        {ctx.mode === 'locked' && (
          <div
            className="pointer-events-none absolute left-1/2 top-3 z-30 w-[min(92%,560px)] -translate-x-1/2 rounded-md border border-amber-300 bg-amber-50/95 px-4 py-2.5 text-center text-sm text-amber-950 shadow-md"
            data-testid="banner-document-read-only"
          >
            <span className="font-semibold">
              {ctx.lockedBy || 'Another workstation'} is editing this file.
            </span>{' '}
            You can still open and read it. Editing will become available when
            they save and close.
          </div>
        )}
      </div>
    </div>
  );
}

export function PdfCanvas({ ctx, pdfProxy }: { ctx: PdfEditorContextType; pdfProxy: pdfjsLib.PDFDocumentProxy | null }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const pageRefs = useRef<(HTMLDivElement | null)[]>([]);
  const [visiblePages, setVisiblePages] = useState<Set<number>>(new Set([0, 1, 2]));
  const [referencePageSize, setReferencePageSize] = useState({
    width: 612,
    height: 792,
  });

  // --- Zoom gestures -------------------------------------------------------
  // Pinch (touch) and ctrl/cmd-wheel zoom live on the scroll container. While
  // a drawing tool is armed the page surface runs touch-action: none and the
  // touch stream belongs to the stroke handlers, so gestures stay disabled;
  // switch to Select or Pan to zoom.
  const isDrawingToolArmed =
    ctx.mode === 'edit' &&
    !ctx.isSaving &&
    !ctx.isApplying &&
    (
      ctx.activeTool === 'pen' ||
      ctx.activeTool === 'highlight' ||
      ctx.activeTool === 'area-highlight' ||
      ctx.activeTool === 'signature'
    );

  const pendingZoomAnchor = useRef<ZoomCommitAnchor | null>(null);

  usePinchZoom({
    containerRef,
    contentRef,
    scale: ctx.scale,
    enabled: !isDrawingToolArmed,
    onCommit: (nextScale, anchor) => {
      pendingZoomAnchor.current = anchor;
      ctx.setScale(nextScale);
    },
  });

  // After a zoom commit re-lays-out the pages, shift scroll so the content
  // under the gesture's focal point stays where the fingers left it.
  useLayoutEffect(() => {
    const anchor = pendingZoomAnchor.current;
    if (!anchor) return;
    pendingZoomAnchor.current = null;
    const container = containerRef.current;
    const content = contentRef.current;
    if (!container || !content) return;
    const ratio = ctx.scale / anchor.oldScale;
    if (!Number.isFinite(ratio) || ratio <= 0) return;
    const rect = content.getBoundingClientRect();
    // scroll-smooth would animate this correction; force it instant.
    const previousBehavior = container.style.scrollBehavior;
    container.style.scrollBehavior = 'auto';
    container.scrollLeft += rect.left + anchor.fx * ratio - anchor.clientX;
    container.scrollTop += rect.top + anchor.fy * ratio - anchor.clientY;
    container.style.scrollBehavior = previousBehavior;
  }, [ctx.scale]);

  // --- Pan tool (mouse drag-to-scroll) -------------------------------------
  // On touch devices one-finger native scrolling already pans in both axes;
  // this covers mice, which have no native drag-to-scroll. Page-surface
  // handlers ignore the pan tool and don't stop propagation, so drags that
  // start on a page bubble here, and handleClick places nothing for pan.
  const panDragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
  } | null>(null);
  const [isPanDragging, setIsPanDragging] = useState(false);

  const handleContainerPointerDown = (e: React.PointerEvent) => {
    if (ctx.activeTool !== 'pan' || e.pointerType !== 'mouse' || e.button !== 0) {
      return;
    }
    const container = containerRef.current;
    if (!container) return;
    panDragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      scrollLeft: container.scrollLeft,
      scrollTop: container.scrollTop,
    };
    container.setPointerCapture(e.pointerId);
    container.style.scrollBehavior = 'auto';
    setIsPanDragging(true);
    e.preventDefault();
  };

  const handleContainerPointerMove = (e: React.PointerEvent) => {
    const drag = panDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const container = containerRef.current;
    if (!container) return;
    container.scrollLeft = drag.scrollLeft - (e.clientX - drag.startX);
    container.scrollTop = drag.scrollTop - (e.clientY - drag.startY);
  };

  const endContainerPanDrag = (e: React.PointerEvent) => {
    const drag = panDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    panDragRef.current = null;
    const container = containerRef.current;
    if (container) {
      if (container.hasPointerCapture(e.pointerId)) {
        container.releasePointerCapture(e.pointerId);
      }
      container.style.scrollBehavior = '';
    }
    setIsPanDragging(false);
  };

  // Handle scaling based on page 1
  useEffect(() => {
    if (!pdfProxy || ctx.viewMode === 'custom') return;
    const container = containerRef.current;
    if (!container) return;

    let active = true;
    let resizeGeneration = 0;

    const updateFittedScale = async () => {
      const generation = ++resizeGeneration;
      const page = await pdfProxy.getPage(ctx.currentPageIndex + 1);
      if (!active || generation !== resizeGeneration) return;

      const baseViewport = page.getViewport({ scale: 1 });
      setReferencePageSize({
        width: baseViewport.width,
        height: baseViewport.height,
      });
      const availableWidth = Math.max(1, container.clientWidth - 16);
      const availableHeight = Math.max(1, container.clientHeight - 16);
      const nextScale =
        ctx.viewMode === 'fit-width'
          ? availableWidth / baseViewport.width
          : Math.min(
              availableWidth / baseViewport.width,
              availableHeight / baseViewport.height,
            );
      const clampedScale = Math.max(0.25, Math.min(5, nextScale));
      if (Math.abs(clampedScale - ctx.scale) > 0.005) {
        ctx.setFittedScale(clampedScale);
      }
    };

    const observer = new ResizeObserver(() => {
      void updateFittedScale();
    });
    observer.observe(container);
    void updateFittedScale();

    return () => {
      active = false;
      resizeGeneration += 1;
      observer.disconnect();
    };
  }, [pdfProxy, ctx.currentPageIndex, ctx.viewMode, ctx.scale, ctx.setFittedScale]);

  // Keep a small overscan window rendered while preserving stable page boxes.
  const isScrollUpdate = useRef(false);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const observer = new IntersectionObserver((entries) => {
      setVisiblePages(prev => {
        const next = new Set(prev);
        entries.forEach(entry => {
          const index = Number((entry.target as HTMLDivElement).dataset.pageIndex);
          if (entry.isIntersecting) {
            next.add(index);
          } else {
            next.delete(index);
          }
        });
        return next;
      });

    }, {
      root: container,
      rootMargin: "1000px 0px", // Load pages well outside viewport
      threshold: [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1]
    });

    pageRefs.current.forEach(ref => {
      if (ref) observer.observe(ref);
    });

    return () => observer.disconnect();
  }, [ctx.numPages]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let frame: number | null = null;
    const updateActivePage = () => {
      frame = null;
      const containerRect = container.getBoundingClientRect();
      const readingLine = containerRect.top + container.clientHeight * 0.45;
      let closestDistance = Number.POSITIVE_INFINITY;
      let closestIndex = -1;

      pageRefs.current.forEach((page, index) => {
        if (!page) return;
        const rect = page.getBoundingClientRect();
        const pagePoint = Math.max(rect.top, Math.min(readingLine, rect.bottom));
        const distance = Math.abs(readingLine - pagePoint);
        if (distance < closestDistance) {
          closestDistance = distance;
          closestIndex = index;
        }
      });

      if (closestIndex >= 0 && closestIndex !== ctx.currentPageIndex) {
        isScrollUpdate.current = true;
        ctx.setCurrentPageIndex(closestIndex);
      }
    };
    const handleScroll = () => {
      if (frame === null) frame = requestAnimationFrame(updateActivePage);
    };

    container.addEventListener('scroll', handleScroll, { passive: true });
    updateActivePage();
    return () => {
      container.removeEventListener('scroll', handleScroll);
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [ctx.currentPageIndex, ctx.numPages, ctx.setCurrentPageIndex]);

  // Scroll to page when sidebar thumbnail is clicked
  useEffect(() => {
    if (isScrollUpdate.current) {
      isScrollUpdate.current = false;
      return;
    }

    const pageEl = pageRefs.current[ctx.currentPageIndex];
    if (pageEl && containerRef.current) {
      pageEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [ctx.currentPageIndex]);

  // Container scrolls BOTH axes: a page zoomed wider than the viewport must
  // pan horizontally. The page stack uses block layout with w-max + min-w-full
  // + mx-auto instead of flex centering — flex centering of overflowing
  // content makes its left edge unscrollable/unreachable.
  return (
    <div
      className="flex-1 overflow-auto bg-muted/20 p-1.5 sm:p-2 relative scroll-smooth"
      style={{
        cursor:
          ctx.activeTool === 'pan'
            ? isPanDragging
              ? 'grabbing'
              : 'grab'
            : undefined,
      }}
      ref={containerRef}
      onPointerDown={handleContainerPointerDown}
      onPointerMove={handleContainerPointerMove}
      onPointerUp={endContainerPanDrag}
      onPointerCancel={endContainerPanDrag}
    >
      <div
        ref={contentRef}
        className="flex flex-col gap-3 pb-12 items-center w-max min-w-full mx-auto"
      >
        {Array.from({ length: ctx.numPages }).map((_, i) => (
          <div
            key={i}
            ref={el => { pageRefs.current[i] = el; }}
            data-page-index={i}
            className="flex justify-center w-full relative"
            style={{
              minHeight: referencePageSize.height * ctx.scale,
            }}
          >
            <PdfPageCanvas
              pageIndex={i}
              ctx={ctx}
              pdfProxy={pdfProxy}
              scrollContainerRef={containerRef as React.RefObject<HTMLDivElement | null>}
              isVisible={
                visiblePages.has(i) ||
                Math.abs(i - ctx.currentPageIndex) <= 1
              }
              estimatedSize={{
                width: referencePageSize.width * ctx.scale,
                height: referencePageSize.height * ctx.scale,
              }}
            />
          </div>
        ))}
      </div>
    </div>
  );
}
