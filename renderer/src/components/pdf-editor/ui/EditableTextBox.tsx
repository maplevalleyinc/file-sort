import { useEffect, useMemo, useRef, useState } from 'react';
import type * as pdfjsLib from 'pdfjs-dist';
import { GripHorizontal, X } from 'lucide-react';
import type { Annotation, PdfRect } from '../engine/pdf-engine';
import { isPdfFreeTextSupported } from '../engine/free-text';
import type { PdfEditorContextType } from '../types';

type DisplayRect = {
  left: number;
  top: number;
  width: number;
  height: number;
};

function toDisplayRect(
  pdfRect: PdfRect,
  viewport: pdfjsLib.PageViewport,
): DisplayRect {
  const corners = [
    viewport.convertToViewportPoint(pdfRect.x, pdfRect.y),
    viewport.convertToViewportPoint(pdfRect.x + pdfRect.width, pdfRect.y),
    viewport.convertToViewportPoint(
      pdfRect.x + pdfRect.width,
      pdfRect.y + pdfRect.height,
    ),
    viewport.convertToViewportPoint(pdfRect.x, pdfRect.y + pdfRect.height),
  ];
  const xs = corners.map(([x]) => x);
  const ys = corners.map(([, y]) => y);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  return {
    left,
    top,
    width: Math.max(24, Math.max(...xs) - left),
    height: Math.max(24, Math.max(...ys) - top),
  };
}

function toPdfRect(
  displayRect: DisplayRect,
  viewport: pdfjsLib.PageViewport,
): PdfRect {
  const corners = [
    viewport.convertToPdfPoint(displayRect.left, displayRect.top),
    viewport.convertToPdfPoint(
      displayRect.left + displayRect.width,
      displayRect.top,
    ),
    viewport.convertToPdfPoint(
      displayRect.left + displayRect.width,
      displayRect.top + displayRect.height,
    ),
    viewport.convertToPdfPoint(
      displayRect.left,
      displayRect.top + displayRect.height,
    ),
  ];
  const xs = corners.map(([x]) => x);
  const ys = corners.map(([, y]) => y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return {
    x,
    y,
    width: Math.max(12, Math.max(...xs) - x),
    height: Math.max(12, Math.max(...ys) - y),
  };
}

export function EditableTextBox({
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
  const initialRect = useMemo(
    () => toDisplayRect(annotation.pdfRect!, viewport),
    [annotation.pdfRect, viewport],
  );
  const [displayRect, setDisplayRect] = useState(initialRect);
  const [draftText, setDraftText] = useState(annotation.text ?? '');
  const [overflowWarning, setOverflowWarning] = useState(false);
  const [characterWarning, setCharacterWarning] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const interactionRef = useRef<{
    type: 'move' | 'resize';
    startX: number;
    startY: number;
    origin: DisplayRect;
  } | null>(null);

  useEffect(() => {
    if (!interactionRef.current) setDisplayRect(initialRect);
  }, [initialRect]);
  useEffect(() => setDraftText(annotation.text ?? ''), [annotation.text]);
  useEffect(() => {
    if (selected && annotation.textMode === 'flowing' && !annotation.text) {
      textareaRef.current?.focus();
    }
  }, [annotation.text, annotation.textMode, selected]);

  const commitText = () => {
    if (draftText === (annotation.text ?? '')) return;
    ctx.updateAnnotation(annotation.id, { text: draftText });
  };
  const commitRect = (rect: DisplayRect) => {
    const next = toPdfRect(rect, viewport);
    const previous = annotation.pdfRect!;
    if (
      Math.abs(next.x - previous.x) < 0.01 &&
      Math.abs(next.y - previous.y) < 0.01 &&
      Math.abs(next.width - previous.width) < 0.01 &&
      Math.abs(next.height - previous.height) < 0.01
    ) {
      return;
    }
    ctx.updateAnnotation(annotation.id, { pdfRect: next });
  };

  const startInteraction = (
    event: React.PointerEvent<HTMLButtonElement>,
    type: 'move' | 'resize',
  ) => {
    event.preventDefault();
    event.stopPropagation();
    onSelect();
    interactionRef.current = {
      type,
      startX: event.clientX,
      startY: event.clientY,
      origin: displayRect,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const continueInteraction = (
    event: React.PointerEvent<HTMLButtonElement>,
  ) => {
    const interaction = interactionRef.current;
    if (!interaction) return;
    const deltaX = event.clientX - interaction.startX;
    const deltaY = event.clientY - interaction.startY;
    setDisplayRect(
      interaction.type === 'move'
        ? {
            ...interaction.origin,
            left: interaction.origin.left + deltaX,
            top: interaction.origin.top + deltaY,
          }
        : {
            ...interaction.origin,
            width: Math.max(48, interaction.origin.width + deltaX),
            height: Math.max(32, interaction.origin.height + deltaY),
          },
    );
  };
  const finishInteraction = (
    event: React.PointerEvent<HTMLButtonElement>,
  ) => {
    if (!interactionRef.current) return;
    event.currentTarget.releasePointerCapture(event.pointerId);
    interactionRef.current = null;
    commitRect(displayRect);
  };

  const fontSize = Math.max(6, annotation.size ?? 14) * ctx.scale;
  const lineHeight =
    Math.max(annotation.size ?? 14, annotation.lineHeight ?? 16.8) * ctx.scale;
  const showBufferedText = annotation.source !== 'pdf';

  return (
    <div
      className="absolute z-20"
      style={{
        left: displayRect.left,
        top: displayRect.top,
        width: displayRect.width,
        height: displayRect.height,
      }}
      onPointerDown={event => {
        if (ctx.mode !== 'edit' || ctx.activeTool !== 'select') return;
        event.stopPropagation();
        onSelect();
      }}
      onClick={event => {
        if (ctx.mode !== 'edit' || ctx.activeTool !== 'select') return;
        event.stopPropagation();
        onSelect();
      }}
      data-testid={`editable-text-${annotation.id}`}
    >
      {selected && ctx.mode === 'edit' && (
        <>
          <button
            type="button"
            className="absolute -top-7 left-0 flex h-7 items-center gap-1 rounded-t border border-b-0 border-primary/70 bg-primary px-2 text-[11px] font-medium text-primary-foreground shadow-sm cursor-move"
            onPointerDown={event => startInteraction(event, 'move')}
            onPointerMove={continueInteraction}
            onPointerUp={finishInteraction}
            aria-label="Move text box"
            data-testid={`move-text-${annotation.id}`}
          >
            <GripHorizontal className="h-3.5 w-3.5" />
            Move
          </button>
          <button
            type="button"
            className="absolute -right-7 -top-7 flex h-7 w-7 items-center justify-center rounded border border-destructive/70 bg-background text-destructive shadow-sm hover:bg-destructive hover:text-destructive-foreground"
            onPointerDown={event => event.stopPropagation()}
            onClick={event => {
              event.stopPropagation();
              ctx.deleteAnnotation(annotation.id);
            }}
            aria-label="Delete text box"
            data-testid={`delete-text-${annotation.id}`}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </>
      )}

      {selected && ctx.mode === 'edit' ? (
        <textarea
          ref={textareaRef}
          value={draftText}
          onChange={event => {
            const nextText = event.target.value;
            if (!isPdfFreeTextSupported(nextText)) {
              setCharacterWarning(true);
              return;
            }
            setCharacterWarning(false);
            if (
              event.target.scrollHeight >
              event.target.clientHeight + 1
            ) {
              setOverflowWarning(true);
              return;
            }
            setOverflowWarning(false);
            setDraftText(nextText);
          }}
          onBlur={commitText}
          onPointerDown={event => event.stopPropagation()}
          onKeyDown={event => {
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
              event.preventDefault();
              event.stopPropagation();
              commitText();
              window.setTimeout(() => void ctx.onSaveAndClose(), 0);
            }
          }}
          className="h-full w-full resize-none overflow-auto border border-primary bg-white/95 p-1 text-left text-black shadow-sm outline-none focus:ring-2 focus:ring-primary/30"
          style={{
            fontFamily: 'Helvetica, Arial, sans-serif',
            fontSize,
            lineHeight: `${lineHeight}px`,
            padding: `${Math.max(0, annotation.padding ?? 4) * ctx.scale}px`,
          }}
          aria-label="Editable PDF text"
          data-testid={`input-text-${annotation.id}`}
        />
      ) : (
        <div
          className="h-full w-full overflow-hidden whitespace-pre-wrap p-1 text-left"
          style={{
            color: showBufferedText ? annotation.color ?? '#000000' : 'transparent',
            fontFamily: 'Helvetica, Arial, sans-serif',
            fontSize,
            lineHeight: `${lineHeight}px`,
            padding: `${Math.max(0, annotation.padding ?? 4) * ctx.scale}px`,
            pointerEvents:
              ctx.mode === 'edit' && ctx.activeTool === 'select'
                ? 'auto'
                : 'none',
          }}
        >
          {showBufferedText ? draftText : null}
        </div>
      )}

      {selected && (overflowWarning || characterWarning) && (
        <div className="absolute bottom-1 left-1 right-6 rounded-sm bg-destructive px-2 py-1 text-[11px] font-medium leading-tight text-destructive-foreground shadow">
          {characterWarning
            ? 'PDF text supports standard keyboard characters only.'
            : 'Text area is full. Shorten the text or resize the box.'}
        </div>
      )}

      {selected && ctx.mode === 'edit' && (
        <button
          type="button"
          className="absolute -bottom-1.5 -right-1.5 h-3.5 w-3.5 cursor-nwse-resize rounded-sm border border-primary bg-background shadow-sm"
          onPointerDown={event => startInteraction(event, 'resize')}
          onPointerMove={continueInteraction}
          onPointerUp={finishInteraction}
          aria-label="Resize text box"
          data-testid={`resize-text-${annotation.id}`}
        />
      )}
    </div>
  );
}