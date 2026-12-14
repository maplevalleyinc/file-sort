import { useEffect, useMemo, useRef, useState } from 'react';
import type * as pdfjsLib from 'pdfjs-dist';
import { Move, Trash2 } from 'lucide-react';
import type { Annotation, Point } from '../engine/pdf-engine';
import type { PdfEditorContextType } from '../types';

type Transform = {
  dx: number;
  dy: number;
  scaleX: number;
  scaleY: number;
};

type Bounds = {
  left: number;
  top: number;
  width: number;
  height: number;
};

function getPdfGeometry(annotation: Annotation): Point[] {
  if (annotation.quads?.length) {
    return annotation.quads.flatMap(quad => quad.pdfPoints);
  }
  if (annotation.pdfPoints?.length) return annotation.pdfPoints;
  if (annotation.pdfRect) {
    const { x, y, width, height } = annotation.pdfRect;
    return [
      { x, y },
      { x: x + width, y },
      { x: x + width, y: y + height },
      { x, y: y + height },
    ];
  }
  return [];
}

function getBounds(
  annotation: Annotation,
  viewport: pdfjsLib.PageViewport,
): Bounds | null {
  const points = getPdfGeometry(annotation).map(point => {
    const [x, y] = viewport.convertToViewportPoint(point.x, point.y);
    return { x, y };
  });
  if (points.length === 0) return null;
  const xs = points.map(point => point.x);
  const ys = points.map(point => point.y);
  const padding = Math.max(5, (annotation.width ?? 2) * viewport.scale);
  const left = Math.min(...xs) - padding;
  const top = Math.min(...ys) - padding;
  const right = Math.max(...xs) + padding;
  const bottom = Math.max(...ys) + padding;
  return {
    left,
    top,
    width: Math.max(14, right - left),
    height: Math.max(14, bottom - top),
  };
}

function transformPoint(
  point: Point,
  viewport: pdfjsLib.PageViewport,
  bounds: Bounds,
  transform: Transform,
) {
  const [displayX, displayY] = viewport.convertToViewportPoint(point.x, point.y);
  const transformedX =
    bounds.left +
    (displayX - bounds.left) * transform.scaleX +
    transform.dx;
  const transformedY =
    bounds.top +
    (displayY - bounds.top) * transform.scaleY +
    transform.dy;
  const [x, y] = viewport.convertToPdfPoint(transformedX, transformedY);
  return { x, y };
}

function buildUpdates(
  annotation: Annotation,
  viewport: pdfjsLib.PageViewport,
  bounds: Bounds,
  transform: Transform,
): Partial<Annotation> {
  if (annotation.quads?.length) {
    return {
      quads: annotation.quads.map(quad => {
        const pdfPoints = quad.pdfPoints.map(point =>
          transformPoint(point, viewport, bounds, transform),
        ) as typeof quad.pdfPoints;
        const points = pdfPoints.map(point => {
          const [x, y] = viewport.convertToViewportPoint(point.x, point.y);
          return { x: x / viewport.scale, y: y / viewport.scale };
        }) as typeof quad.points;
        return { points, pdfPoints };
      }),
    };
  }
  if (annotation.pdfPoints?.length) {
    const pdfPoints = annotation.pdfPoints.map(point =>
      transformPoint(point, viewport, bounds, transform),
    );
    return {
      pdfPoints,
      points: pdfPoints.map(point => {
        const [x, y] = viewport.convertToViewportPoint(point.x, point.y);
        return { x: x / viewport.scale, y: y / viewport.scale };
      }),
    };
  }
  if (annotation.pdfRect) {
    const corners = getPdfGeometry(annotation).map(point =>
      transformPoint(point, viewport, bounds, transform),
    );
    const xs = corners.map(point => point.x);
    const ys = corners.map(point => point.y);
    return {
      pdfRect: {
        x: Math.min(...xs),
        y: Math.min(...ys),
        width: Math.max(...xs) - Math.min(...xs),
        height: Math.max(...ys) - Math.min(...ys),
      },
    };
  }
  return {};
}

export function EditableVisualAnnotation({
  annotation,
  viewport,
  ctx,
  selected,
  onSelect,
}: {
  annotation: Annotation;
  viewport: pdfjsLib.PageViewport;
  ctx: PdfEditorContextType;
  selected: boolean;
  onSelect: () => void;
}) {
  const bounds = useMemo(
    () => getBounds(annotation, viewport),
    [annotation, viewport],
  );
  const [preview, setPreview] = useState<Transform>({
    dx: 0,
    dy: 0,
    scaleX: 1,
    scaleY: 1,
  });
  const interactionRef = useRef<{
    mode: 'move' | 'resize';
    pointerId: number;
    startX: number;
    startY: number;
  } | null>(null);
  const previewRef = useRef(preview);
  previewRef.current = preview;

  useEffect(() => {
    if (!selected || ctx.mode !== 'edit') return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Delete' && event.key !== 'Backspace') return;
      const target = event.target as HTMLElement | null;
      if (
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.isContentEditable
      ) {
        return;
      }
      event.preventDefault();
      ctx.deleteAnnotation(annotation.id);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [annotation.id, ctx, selected]);

  if (!bounds || annotation.deleted) return null;

  const beginInteraction = (
    event: React.PointerEvent,
    mode: 'move' | 'resize',
  ) => {
    if (ctx.activeTool !== 'select' || ctx.isApplying || ctx.isSaving) return;
    event.preventDefault();
    event.stopPropagation();
    onSelect();
    interactionRef.current = {
      mode,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
    };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic pointer events and some assistive input methods do not
      // establish an active native pointer, so capture is unavailable.
    }
  };

  const updateInteraction = (event: React.PointerEvent) => {
    const interaction = interactionRef.current;
    if (!interaction || interaction.pointerId !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    const deltaX = event.clientX - interaction.startX;
    const deltaY = event.clientY - interaction.startY;
    if (interaction.mode === 'move') {
      setPreview({ dx: deltaX, dy: deltaY, scaleX: 1, scaleY: 1 });
      return;
    }
    setPreview({
      dx: 0,
      dy: 0,
      scaleX: Math.max(0.2, (bounds.width + deltaX) / bounds.width),
      scaleY: Math.max(0.2, (bounds.height + deltaY) / bounds.height),
    });
  };

  const finishInteraction = (event: React.PointerEvent) => {
    const interaction = interactionRef.current;
    if (!interaction || interaction.pointerId !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    interactionRef.current = null;
    const transform = previewRef.current;
    setPreview({ dx: 0, dy: 0, scaleX: 1, scaleY: 1 });
    if (
      Math.abs(transform.dx) < 0.5 &&
      Math.abs(transform.dy) < 0.5 &&
      Math.abs(transform.scaleX - 1) < 0.005 &&
      Math.abs(transform.scaleY - 1) < 0.005
    ) {
      return;
    }
    ctx.updateAnnotation(
      annotation.id,
      buildUpdates(annotation, viewport, bounds, transform),
    );
  };

  const transformedWidth = bounds.width * preview.scaleX;
  const transformedHeight = bounds.height * preview.scaleY;
  const canSelectHighlightFromHighlightTool =
    annotation.type === 'highlight' &&
    (ctx.activeTool === 'highlight' || ctx.activeTool === 'area-highlight');
  const canReceivePointerEvents =
    ctx.mode === 'edit' &&
    (ctx.activeTool === 'select' || canSelectHighlightFromHighlightTool);

  return (
    <div
      className={`absolute z-20 ${
        selected
          ? 'touch-none border-2 border-primary bg-primary/5'
          : 'border border-transparent hover:border-primary/50'
      }`}
      style={{
        left: bounds.left + preview.dx,
        top: bounds.top + preview.dy,
        width: transformedWidth,
        height: transformedHeight,
        pointerEvents: canReceivePointerEvents ? 'auto' : 'none',
        cursor: ctx.activeTool === 'select' ? 'move' : 'pointer',
      }}
      onPointerDown={event => {
        if (canSelectHighlightFromHighlightTool) {
          event.preventDefault();
          event.stopPropagation();
          onSelect();
          ctx.setActiveTool('select');
          return;
        }
        beginInteraction(event, 'move');
      }}
      onClick={event => {
        event.stopPropagation();
        onSelect();
      }}
      onPointerMove={updateInteraction}
      onPointerUp={finishInteraction}
      onPointerCancel={finishInteraction}
      data-testid={`editable-annotation-${annotation.id}`}
      aria-label={`Editable ${annotation.type} annotation`}
    >
      {selected && (
        <>
          <div className="absolute -top-9 left-0 flex h-8 items-center gap-1 rounded-md border bg-background px-1 shadow-sm">
            <Move className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
            <span className="px-1 text-xs font-medium capitalize">
              {annotation.type}
            </span>
            <label
              className="relative h-5 w-5 cursor-pointer overflow-hidden rounded-full border"
              title="Change annotation color"
            >
              <span
                className="absolute inset-0"
                style={{ backgroundColor: annotation.color ?? '#000000' }}
              />
              <input
                type="color"
                className="absolute inset-0 cursor-pointer opacity-0"
                value={annotation.color ?? '#000000'}
                onPointerDown={event => event.stopPropagation()}
                onChange={event =>
                  ctx.updateAnnotation(annotation.id, {
                    color: event.currentTarget.value,
                  })
                }
                aria-label="Annotation color"
              />
            </label>
            <button
              type="button"
              className="inline-flex h-6 w-6 items-center justify-center rounded text-destructive hover:bg-destructive/10"
              onPointerDown={event => event.stopPropagation()}
              onClick={event => {
                event.preventDefault();
                event.stopPropagation();
                ctx.deleteAnnotation(annotation.id);
              }}
              title="Delete annotation"
              aria-label="Delete annotation"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
          <button
            type="button"
            className="absolute -bottom-2 -right-2 h-4 w-4 cursor-se-resize rounded-sm border-2 border-background bg-primary shadow"
            onPointerDown={event => beginInteraction(event, 'resize')}
            onPointerMove={updateInteraction}
            onPointerUp={finishInteraction}
            onPointerCancel={finishInteraction}
            title="Resize annotation"
            aria-label="Resize annotation"
          />
        </>
      )}
    </div>
  );
}