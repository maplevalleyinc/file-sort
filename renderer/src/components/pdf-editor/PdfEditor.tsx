import { forwardRef, useState, useEffect, useCallback, useImperativeHandle, useRef } from 'react';
import { PdfEditorProps, ActiveTool, PdfEditorContextType, PdfViewMode, type PdfEditorHandle } from './types';
import { Annotation, loadPdfSource, loadPdfProxy, applyAnnotations, rotatePage, deletePage, movePage, insertPdfBytes, StampPreset, type LoadedPdfSource } from './engine/pdf-engine';
import { readEditableTextAnnotations } from './engine/free-text';
import { readEditableVisualAnnotations } from './engine/editable-visual-annotations';
import { saveRecoveryState, loadRecoveryState, clearRecoveryState } from './storage/indexed-db';
import { PdfRibbon } from './ui/PdfRibbon';
import { PdfSidebar } from './ui/PdfSidebar';
import { PdfCanvas } from './ui/PdfCanvas';
import { PdfSplitDialog } from './ui/PdfSplitDialog';
import { Spinner } from '@/components/ui/spinner';
import { Button } from '@/components/ui/button';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useToast } from '@/hooks/use-toast';
import type * as pdfjsLib from 'pdfjs-dist';

// ---------------------------------------------------------------------------
// Undo / redo history
//
// Two entry kinds keep memory bounded: annotation adds undo by popping the
// live annotation array (tiny), while structural edits (rotate, move, delete,
// insert, annotation bakes) snapshot the prior PDF bytes + annotations by
// reference — the byte arrays already exist, so no copies are made. Snapshot
// entries are capped separately because each one pins a full PDF in memory.
// ---------------------------------------------------------------------------
const MAX_HISTORY_ENTRIES = 50;
const MAX_SNAPSHOT_ENTRIES = 5;
const EMPTY_INITIAL_ANNOTATIONS: Annotation[] = [];

type SnapshotEntry = {
  kind: 'snapshot';
  bytes: Uint8Array;
  annotations: Annotation[];
  pageIndex: number;
};

type HistoryEntry =
  | { kind: 'annotation'; annotation: Annotation }
  | SnapshotEntry;

function trimHistory(stack: HistoryEntry[]): HistoryEntry[] {
  let next = stack;
  if (next.length > MAX_HISTORY_ENTRIES) {
    next = next.slice(next.length - MAX_HISTORY_ENTRIES);
  }
  const snapshotIndexes: number[] = [];
  next.forEach((entry, index) => {
    if (entry.kind === 'snapshot') snapshotIndexes.push(index);
  });
  if (snapshotIndexes.length > MAX_SNAPSHOT_ENTRIES) {
    // Dropping a snapshot makes every older entry unreachable, so cut the
    // stack from the bottom through the oldest snapshot.
    next = next.slice(snapshotIndexes[0] + 1);
  }
  return next;
}

function bytesAreEqual(left: Uint8Array, right: Uint8Array) {
  if (left.byteLength !== right.byteLength) return false;
  for (let index = 0; index < left.byteLength; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

export const PdfEditor = forwardRef<PdfEditorHandle, PdfEditorProps>(function PdfEditor({
  fileId,
  fileName,
  revision,
  recoveryScope,
  sourceUrl,
  mode,
  lockedBy,
  isSaving,
  onSave,
  onSaveOutput,
  onDiscardAndClose,
  initialAnnotations = EMPTY_INITIAL_ANNOTATIONS,
  initialActiveTool = 'select',
}, ref) {
  const [pdfBytes, setPdfBytes] = useState<Uint8Array | null>(null);
  const [pdfProxy, setPdfProxy] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isApplying, setIsApplying] = useState(false);
  const [isPrinting, setIsPrinting] = useState(false);
  
  const [activeTool, setActiveTool] = useState<ActiveTool>(initialActiveTool);
  const [currentPageIndex, setCurrentPageIndex] = useState(0);
  const [numPages, setNumPages] = useState(0);
  const [scale, setScale] = useState(1.0);
  const [viewMode, setViewMode] = useState<PdfViewMode>('fit-width');
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [stampPreset, setStampPreset] = useState<StampPreset>('COMPLETED');
  const [highlightColor, setHighlightColor] = useState(() => {
    try {
      return window.localStorage.getItem('pdf-highlight-color') || '#00d9dc';
    } catch {
      return '#00d9dc';
    }
  });
  const [highlightOpacity, setHighlightOpacity] = useState(() => {
    try {
      const stored = Number(
        window.localStorage.getItem('pdf-highlight-opacity'),
      );
      return stored >= 0.25 && stored <= 0.75 ? stored : 0.48;
    } catch {
      return 0.48;
    }
  });
  // Thumbnails start collapsed; they auto-expand only for multi-page PDFs
  // (see the numPages boundary effect below). Manual toggling always wins
  // until the page count crosses the single-page boundary again.
  const [isSidebarOpen, setSidebarOpen] = useState(false);
  const { toast } = useToast();
  
  const [splitDialogOpen, setSplitDialogOpen] = useState(false);
  const [recoveredUnsavedChanges, setRecoveredUnsavedChanges] = useState(false);
  const [closeConfirmOpen, setCloseConfirmOpen] = useState(false);
  const [closeActionPending, setCloseActionPending] = useState<
    'save' | 'discard' | null
  >(null);
  // Declared before the sourceOwnerRef render block below, which clears them
  // synchronously when the source URL / revision changes.
  const [undoStack, setUndoStack] = useState<HistoryEntry[]>([]);
  const [redoStack, setRedoStack] = useState<HistoryEntry[]>([]);
  const autosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recoveryWriteRef = useRef<Promise<void>>(Promise.resolve());
  const lastSavedAnnotations = useRef<Annotation[]>([]);
  const operationInFlightRef = useRef(false);
  const discardingRef = useRef(false);
  const historyGuardActiveRef = useRef(false);
  const bypassNextPopRef = useRef(false);
  const browserBackPendingRef = useRef(false);
  const closeConfirmOpenRef = useRef(false);
  // The ownership key covers everything that identifies a document session.
  // A change to ANY part (file identity, revision, or source URL) bumps the
  // generation, which invalidates all in-flight operations at their next
  // guard check — even if the caller happens to keep the same URL.
  const sourceKey = `${fileId}\u0000${revision}\u0000${sourceUrl}`;
  const sourceOwnerRef = useRef({ key: sourceKey, generation: 1 });
  if (sourceOwnerRef.current.key !== sourceKey) {
    sourceOwnerRef.current = {
      key: sourceKey,
      generation: sourceOwnerRef.current.generation + 1,
    };
    // Invalidate edit history synchronously on a source/revision switch —
    // stale entries must never be applied to a different document revision.
    if (undoStack.length > 0) setUndoStack([]);
    if (redoStack.length > 0) setRedoStack([]);
  }
  const sourceGeneration = sourceOwnerRef.current.generation;
  const sourceLoadRef = useRef<{
    url: string;
    generation: number;
    promise: Promise<LoadedPdfSource>;
  } | null>(null);
  const currentProxyRef = useRef<{
    proxy: pdfjsLib.PDFDocumentProxy;
    generation: number;
  } | null>(null);
  const mountedSourceGenerationRef = useRef<number | null>(null);
  const destroyedProxiesRef = useRef(new WeakSet<pdfjsLib.PDFDocumentProxy>());
  const previousNumPagesRef = useRef(0);

  useEffect(() => {
    try {
      window.localStorage.setItem('pdf-highlight-color', highlightColor);
      window.localStorage.setItem(
        'pdf-highlight-opacity',
        String(highlightOpacity),
      );
    } catch {
      // Preferences are best-effort when storage is unavailable.
    }
  }, [highlightColor, highlightOpacity]);

  // Auto-expand thumbnails only for multi-page documents. Runs on initial
  // load (0 -> N) and whenever editing crosses the single-page boundary
  // (insert: 1 -> 2 opens, delete: 2 -> 1 collapses). Manual toggles persist
  // between boundary crossings.
  useEffect(() => {
    const previous = previousNumPagesRef.current;
    previousNumPagesRef.current = numPages;
    if (numPages === previous) return;
    if (numPages > 1 && previous <= 1) {
      setSidebarOpen(window.innerWidth > 768);
    } else if (numPages <= 1 && previous > 1) {
      setSidebarOpen(false);
    }
  }, [numPages]);

  const destroyPdfProxy = useCallback((proxy: pdfjsLib.PDFDocumentProxy) => {
    if (destroyedProxiesRef.current.has(proxy)) return;
    destroyedProxiesRef.current.add(proxy);
    void proxy.loadingTask.destroy();
  }, []);

  const getSourceLoad = useCallback(() => {
    if (
      sourceLoadRef.current?.url === sourceUrl &&
      sourceLoadRef.current.generation === sourceGeneration
    ) {
      return sourceLoadRef.current.promise;
    }
    const promise = loadPdfSource(sourceUrl);
    sourceLoadRef.current = {
      url: sourceUrl,
      generation: sourceGeneration,
      promise,
    };
    void promise.catch(() => {
      if (sourceLoadRef.current?.promise === promise) {
        sourceLoadRef.current = null;
      }
    });
    return promise;
  }, [sourceGeneration, sourceUrl]);

  const replacePdfProxy = useCallback((proxy: pdfjsLib.PDFDocumentProxy) => {
    const previous = currentProxyRef.current?.proxy ?? null;
    currentProxyRef.current = { proxy, generation: sourceGeneration };
    setPdfProxy(proxy);
    if (previous && previous !== proxy) {
      destroyPdfProxy(previous);
    }
  }, [destroyPdfProxy, sourceGeneration]);

  const discardSourceLoad = useCallback((generation: number) => {
    const sourceLoad = sourceLoadRef.current;
    if (sourceLoad?.generation !== generation) return;
    sourceLoadRef.current = null;
    void sourceLoad.promise.then(({ proxy }) => {
      if (
        currentProxyRef.current?.proxy !== proxy ||
        currentProxyRef.current.generation !== sourceLoad.generation
      ) {
        destroyPdfProxy(proxy);
      }
    }).catch(() => undefined);
  }, [destroyPdfProxy]);

  const persistRecovery = useCallback((payload: {
    data: Uint8Array;
    annotations: Annotation[];
  }) => {
    const write = recoveryWriteRef.current.then(() =>
      saveRecoveryState(recoveryScope, fileId, revision, payload),
    );
    recoveryWriteRef.current = write.catch(() => undefined);
    return write;
  }, [fileId, recoveryScope, revision]);

  const clearPersistedRecovery = useCallback(() => {
    const clear = recoveryWriteRef.current.then(() =>
      clearRecoveryState(recoveryScope, fileId, revision),
    );
    recoveryWriteRef.current = clear.catch(() => undefined);
    return clear;
  }, [fileId, recoveryScope, revision]);

  // Initialization
  useEffect(() => {
    let active = true;
    const generation = sourceGeneration;
    const init = async () => {
      const hasCurrentDisplay =
        currentProxyRef.current?.generation === generation;
      if (!hasCurrentDisplay) {
        setIsLoading(true);
      }
      try {
        // Start the remote/preloaded byte handoff immediately. Recovery lookup
        // runs in parallel so opening edit mode never serializes IndexedDB
        // access ahead of the PDF download and parse.
        const sourcePromise = getSourceLoad();
        const payload =
          mode === 'edit'
            ? await loadRecoveryState(recoveryScope, fileId, revision)
            : null;
        if (
          !active ||
          sourceOwnerRef.current.generation !== generation
        ) {
          return;
        }
        let bytes: Uint8Array;
        let proxy: pdfjsLib.PDFDocumentProxy;
        let loadedAnnotations: Annotation[] = [];
        let initialRecoveryIsDirty = false;
        if (payload) {
          loadedAnnotations = payload.annotations || [];
          const source = await sourcePromise;
          initialRecoveryIsDirty =
            loadedAnnotations.some(
              annotation =>
                annotation.source !== 'pdf' || annotation.deleted,
            ) ||
            !bytesAreEqual(payload.data, source.bytes);
          if (initialRecoveryIsDirty) {
            bytes = payload.data;
            discardSourceLoad(generation);
            proxy = await loadPdfProxy(bytes);
            if (
              !active ||
              sourceOwnerRef.current.generation !== generation
            ) {
              destroyPdfProxy(proxy);
              return;
            }
          } else {
            // Older clients could persist the untouched source as a recovery
            // record. Treat it as clean and remove the false recovery entry.
            bytes = source.bytes;
            proxy = source.proxy;
            void clearPersistedRecovery();
          }
        } else {
          const source = await sourcePromise;
          bytes = source.bytes;
          proxy = source.proxy;
        }
        
        if (!active) return;
        if (mode === 'edit') {
          const [embeddedTextAnnotations, embeddedVisualAnnotations] =
            await Promise.all([
              readEditableTextAnnotations(proxy, bytes),
              readEditableVisualAnnotations(bytes),
            ]);
          const embeddedAnnotations = [
            ...embeddedTextAnnotations,
            ...embeddedVisualAnnotations,
          ];
          if (payload && initialRecoveryIsDirty) {
            const recoveredAnnotations = payload.annotations || [];
            const recoveredRefs = new Set(
              recoveredAnnotations
                .map(annotation => annotation.pdfObjectRef)
                .filter((value): value is string => Boolean(value)),
            );
            loadedAnnotations = [
              ...embeddedAnnotations.filter(
                annotation =>
                  !annotation.pdfObjectRef ||
                  !recoveredRefs.has(annotation.pdfObjectRef),
              ),
              ...recoveredAnnotations,
            ];
          } else {
            loadedAnnotations =
              embeddedAnnotations.length > 0
                ? embeddedAnnotations
                : initialAnnotations;
          }
        }
        if (
          !active ||
          sourceOwnerRef.current.generation !== generation
        ) {
          return;
        }
        setPdfBytes(bytes);
        setRecoveredUnsavedChanges(initialRecoveryIsDirty);
        setAnnotations(loadedAnnotations);
        lastSavedAnnotations.current = loadedAnnotations;
        setUndoStack([]);
        setRedoStack([]);
        replacePdfProxy(proxy);
        setNumPages(proxy.numPages);
      } catch (err: any) {
        if (active) {
          toast({ title: 'Failed to load PDF', description: err.message, variant: 'destructive' });
        }
      } finally {
        if (active) setIsLoading(false);
      }
    };
    init();
    return () => { active = false; };
  }, [clearPersistedRecovery, destroyPdfProxy, discardSourceLoad, fileId, getSourceLoad, initialAnnotations, mode, recoveryScope, replacePdfProxy, revision, sourceGeneration, toast]);

  useEffect(() => {
    const generation = sourceGeneration;
    mountedSourceGenerationRef.current = generation;
    return () => {
      if (mountedSourceGenerationRef.current === generation) {
        mountedSourceGenerationRef.current = null;
      }
      const sourceLoad =
        sourceLoadRef.current?.generation === generation
          ? sourceLoadRef.current
          : null;
      const displayedProxy =
        currentProxyRef.current?.generation === generation
          ? currentProxyRef.current.proxy
          : null;

      setTimeout(() => {
        if (mountedSourceGenerationRef.current === generation) return;
        if (
          displayedProxy &&
          currentProxyRef.current?.proxy === displayedProxy &&
          currentProxyRef.current.generation === generation
        ) {
          currentProxyRef.current = null;
          destroyPdfProxy(displayedProxy);
        }
        if (sourceLoad) {
          void sourceLoad.promise.then(({ proxy }) => {
            if (
              proxy !== displayedProxy &&
              !(
                currentProxyRef.current?.proxy === proxy &&
                currentProxyRef.current.generation === generation
              )
            ) {
              destroyPdfProxy(proxy);
            }
          }).catch(() => undefined);
        }
      }, 0);
    };
  }, [destroyPdfProxy, sourceGeneration]);

  // Debounced auto-save annotations to IDB
  useEffect(() => {
    if (autosaveTimerRef.current) {
      clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    if (mode !== 'edit' || !pdfBytes || discardingRef.current) return;
    if (annotations === lastSavedAnnotations.current) return;

    autosaveTimerRef.current = setTimeout(() => {
      autosaveTimerRef.current = null;
      persistRecovery({ data: pdfBytes, annotations })
        .then(() => { lastSavedAnnotations.current = annotations; })
        .catch((e: Error) => {
          toast({
            title: 'Local recovery failed',
            description: e.message,
            variant: 'destructive',
          });
        });
    }, 3000);

    return () => {
      if (autosaveTimerRef.current) {
        clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
    };
  }, [annotations, mode, pdfBytes, persistRecovery, toast]);

  const hasUnsavedChanges =
    mode === 'edit' &&
    (recoveredUnsavedChanges ||
      undoStack.length > 0 ||
      annotations.some(
        annotation =>
          annotation.deleted ||
          (annotation.source !== 'pdf' &&
            (annotation.type !== 'text' ||
              Boolean(annotation.text?.trim()))),
      ));
  const hasUnsavedChangesRef = useRef(hasUnsavedChanges);
  hasUnsavedChangesRef.current = hasUnsavedChanges;

  useEffect(() => {
    if (mode !== 'edit') return;

    const armHistoryGuard = () => {
      if (historyGuardActiveRef.current) return;
      window.history.pushState(
        { pdfUnsavedChangesGuard: sourceKey },
        '',
        window.location.href,
      );
      historyGuardActiveRef.current = true;
    };

    if (hasUnsavedChanges) {
      armHistoryGuard();
    } else if (historyGuardActiveRef.current) {
      // Remove the same-URL guard entry when undo returns to the clean state.
      bypassNextPopRef.current = true;
      historyGuardActiveRef.current = false;
      window.history.back();
    }

    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!hasUnsavedChangesRef.current) return;
      event.preventDefault();
      event.returnValue = '';
    };
    const handlePopState = () => {
      if (bypassNextPopRef.current) {
        bypassNextPopRef.current = false;
        return;
      }
      if (!hasUnsavedChangesRef.current) return;
      // The sentinel was just popped. Restore it synchronously before showing
      // the dialog so a rapid second Back cannot escape the decision.
      window.history.pushState(
        { pdfUnsavedChangesGuard: sourceKey },
        '',
        window.location.href,
      );
      historyGuardActiveRef.current = true;
      if (closeConfirmOpenRef.current) return;
      browserBackPendingRef.current = true;
      closeConfirmOpenRef.current = true;
      setCloseConfirmOpen(true);
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      window.removeEventListener('popstate', handlePopState);
    };
  }, [hasUnsavedChanges, mode, sourceKey]);

  // Update rendering when bytes change from structural edits. Commits state
  // only if the document generation is unchanged after the async parse;
  // returns null (and destroys the stale proxy) otherwise.
  const reloadProxy = useCallback(async (newBytes: Uint8Array) => {
    const generation = sourceOwnerRef.current.generation;
    const proxy = await loadPdfProxy(newBytes);
    if (sourceOwnerRef.current.generation !== generation) {
      destroyPdfProxy(proxy);
      return null;
    }
    setPdfBytes(newBytes);
    replacePdfProxy(proxy);
    setNumPages(proxy.numPages);
    if (currentPageIndex >= proxy.numPages) {
      setCurrentPageIndex(Math.max(0, proxy.numPages - 1));
    }
    return proxy;
  }, [currentPageIndex, destroyPdfProxy, replacePdfProxy]);

  const reparseEmbeddedAnnotations = useCallback(
    async (proxy: pdfjsLib.PDFDocumentProxy, bytes: Uint8Array) => {
      const [textAnnotations, visualAnnotations] = await Promise.all([
        readEditableTextAnnotations(proxy, bytes),
        readEditableVisualAnnotations(bytes),
      ]);
      const parsed = [...textAnnotations, ...visualAnnotations];
      setAnnotations(parsed);
      lastSavedAnnotations.current = parsed;
      return parsed;
    },
    [],
  );

  // Snapshot of the current document state, taken BEFORE an edit so undo can
  // restore it. Byte arrays and annotation arrays are captured by reference —
  // both are treated as immutable throughout the editor.
  const takeSnapshot = (): SnapshotEntry | null => {
    if (!pdfBytes) return null;
    return {
      kind: 'snapshot',
      bytes: pdfBytes,
      annotations,
      pageIndex: currentPageIndex,
    };
  };

  // Every new edit lands on the undo stack and invalidates redo history.
  const recordEdit = (entry: HistoryEntry) => {
    setUndoStack(prev => trimHistory([...prev, entry]));
    setRedoStack([]);
  };

  // Auto-save recovery every 3s if there are structural changes or annotations pending
  // We'll just save the bytes on structural changes directly to IDB.
  // For annotations, we burn them before structural edits or saves.
  const flushAnnotationsToBytes = useCallback(async () => {
    if (!pdfBytes) return null;
    // Nothing to bake — the current bytes are already final.
    if (annotations.length === 0) return pdfBytes;
    const generation = sourceOwnerRef.current.generation;
    if (autosaveTimerRef.current) {
      clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    setIsApplying(true);
    try {
      const newBytes = await applyAnnotations(pdfBytes, annotations);
      if (sourceOwnerRef.current.generation !== generation) return null;
      const proxy = await reloadProxy(newBytes);
      if (!proxy) return null;
      const embeddedAnnotations = await reparseEmbeddedAnnotations(
        proxy,
        newBytes,
      );
      if (sourceOwnerRef.current.generation !== generation) return null;
      await persistRecovery({ data: newBytes, annotations: embeddedAnnotations });
      return newBytes;
    } catch (e: any) {
      toast({ title: 'Apply failed', description: e.message, variant: 'destructive' });
      return null;
    } finally {
      setIsApplying(false);
    }
  }, [annotations, pdfBytes, persistRecovery, reloadProxy, reparseEmbeddedAnnotations, toast]);

  const beginEditOperation = () => {
    if (
      mode !== 'edit' ||
      isSaving ||
      isApplying ||
      operationInFlightRef.current
    ) {
      return false;
    }
    operationInFlightRef.current = true;
    return true;
  };

  // Restores a snapshot (used by both undo and redo). Reloads the proxy only
  // when the bytes actually differ; annotation-only snapshots stay instant.
  // Returns false without committing anything if the document generation
  // changed while the restore was in flight.
  const restoreSnapshot = async (entry: SnapshotEntry): Promise<boolean> => {
    let pageCount = numPages;
    if (entry.bytes !== pdfBytes) {
      const proxy = await reloadProxy(entry.bytes);
      if (!proxy) return false;
      pageCount = proxy.numPages;
    }
    setAnnotations(entry.annotations);
    lastSavedAnnotations.current = entry.annotations;
    setCurrentPageIndex(Math.max(0, Math.min(entry.pageIndex, pageCount - 1)));
    await persistRecovery({ data: entry.bytes, annotations: entry.annotations });
    return true;
  };

  const handleUndo = async () => {
    const entry = undoStack[undoStack.length - 1];
    if (!entry || !pdfBytes || !beginEditOperation()) return;
    const generation = sourceGeneration;
    try {
      if (entry.kind === 'annotation') {
        // Fully synchronous — cannot race a generation switch.
        setUndoStack(prev => prev.slice(0, -1));
        setRedoStack(prev => trimHistory([...prev, entry]));
        setAnnotations(prev => prev.slice(0, -1));
      } else {
        const counterpart: SnapshotEntry = {
          kind: 'snapshot',
          bytes: pdfBytes,
          annotations,
          pageIndex: currentPageIndex,
        };
        setIsApplying(true);
        try {
          const restored = await restoreSnapshot(entry);
          if (!restored || sourceOwnerRef.current.generation !== generation) return;
          setUndoStack(prev => prev.slice(0, -1));
          setRedoStack(prev => trimHistory([...prev, counterpart]));
        } finally {
          setIsApplying(false);
        }
      }
    } catch (err: any) {
      toast({ title: 'Undo Failed', description: err.message, variant: 'destructive' });
    } finally {
      operationInFlightRef.current = false;
    }
  };

  const handleRedo = async () => {
    const entry = redoStack[redoStack.length - 1];
    if (!entry || !pdfBytes || !beginEditOperation()) return;
    const generation = sourceGeneration;
    try {
      if (entry.kind === 'annotation') {
        setRedoStack(prev => prev.slice(0, -1));
        setUndoStack(prev => trimHistory([...prev, entry]));
        setAnnotations(prev => [...prev, entry.annotation]);
      } else {
        const counterpart: SnapshotEntry = {
          kind: 'snapshot',
          bytes: pdfBytes,
          annotations,
          pageIndex: currentPageIndex,
        };
        setIsApplying(true);
        try {
          const restored = await restoreSnapshot(entry);
          if (!restored || sourceOwnerRef.current.generation !== generation) return;
          setRedoStack(prev => prev.slice(0, -1));
          setUndoStack(prev => trimHistory([...prev, counterpart]));
        } finally {
          setIsApplying(false);
        }
      }
    } catch (err: any) {
      toast({ title: 'Redo Failed', description: err.message, variant: 'destructive' });
    } finally {
      operationInFlightRef.current = false;
    }
  };

  // Keyboard shortcuts: Ctrl/Cmd+Z undoes, Ctrl/Cmd+Shift+Z or Ctrl/Cmd+Y
  // redoes. Refs keep the listener stable while handlers see fresh state.
  const undoShortcutRef = useRef<() => void>(() => {});
  const redoShortcutRef = useRef<() => void>(() => {});
  const saveShortcutRef = useRef<() => void>(() => {});
  undoShortcutRef.current = () => { void handleUndo(); };
  redoShortcutRef.current = () => { void handleRedo(); };

  useEffect(() => {
    if (mode !== 'edit') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key === 'z' && !event.shiftKey) {
        event.preventDefault();
        undoShortcutRef.current();
      } else if (key === 'y' || (key === 'z' && event.shiftKey)) {
        event.preventDefault();
        redoShortcutRef.current();
      } else if (key === 's') {
        event.preventDefault();
        saveShortcutRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mode]);

  // Structural edits
  const handleRotatePage = async (index: number, angle: number) => {
    if (!pdfBytes || !beginEditOperation()) return;
    const generation = sourceGeneration;
    const undoEntry = takeSnapshot();
    const bytesToUse = await flushAnnotationsToBytes();
    if (!bytesToUse || sourceOwnerRef.current.generation !== generation) {
      operationInFlightRef.current = false;
      return;
    }
    // If the flush baked annotations, record now so a failing structural op
    // still leaves the bake undoable.
    let editRecorded = false;
    if (undoEntry && bytesToUse !== undoEntry.bytes) {
      recordEdit(undoEntry);
      editRecorded = true;
    }
    
    setIsApplying(true);
    try {
      const newBytes = await rotatePage(bytesToUse, index, angle);
      if (sourceOwnerRef.current.generation !== generation) return;
      const proxy = await reloadProxy(newBytes);
      if (!proxy) return;
      const embeddedAnnotations = await reparseEmbeddedAnnotations(proxy, newBytes);
      await persistRecovery({ data: newBytes, annotations: embeddedAnnotations });
      if (undoEntry && !editRecorded) recordEdit(undoEntry);
    } catch (err: any) {
      toast({ title: 'Rotate Failed', description: err.message, variant: 'destructive' });
    } finally {
      setIsApplying(false);
      operationInFlightRef.current = false;
    }
  };

  const handleDeletePage = async (index: number) => {
    if (!pdfBytes) return;
    if (numPages <= 1) {
      toast({ title: 'Cannot Delete', description: 'Cannot delete the final remaining page.', variant: 'destructive' });
      return;
    }
    if (!beginEditOperation()) return;
    const generation = sourceGeneration;
    const undoEntry = takeSnapshot();
    const bytesToUse = await flushAnnotationsToBytes();
    if (!bytesToUse || sourceOwnerRef.current.generation !== generation) {
      operationInFlightRef.current = false;
      return;
    }
    let editRecorded = false;
    if (undoEntry && bytesToUse !== undoEntry.bytes) {
      recordEdit(undoEntry);
      editRecorded = true;
    }
    
    setIsApplying(true);
    try {
      const newBytes = await deletePage(bytesToUse, index);
      if (sourceOwnerRef.current.generation !== generation) return;
      const proxy = await reloadProxy(newBytes);
      if (!proxy) return;
      const embeddedAnnotations = await reparseEmbeddedAnnotations(proxy, newBytes);
      await persistRecovery({ data: newBytes, annotations: embeddedAnnotations });
      if (undoEntry && !editRecorded) recordEdit(undoEntry);
    } catch (err: any) {
      toast({ title: 'Delete Failed', description: err.message, variant: 'destructive' });
    } finally {
      setIsApplying(false);
      operationInFlightRef.current = false;
    }
  };

  const handleMovePageUp = async (index: number) => {
    if (!pdfBytes || index <= 0 || !beginEditOperation()) return;
    const generation = sourceGeneration;
    const undoEntry = takeSnapshot();
    const bytesToUse = await flushAnnotationsToBytes();
    if (!bytesToUse || sourceOwnerRef.current.generation !== generation) {
      operationInFlightRef.current = false;
      return;
    }
    let editRecorded = false;
    if (undoEntry && bytesToUse !== undoEntry.bytes) {
      recordEdit(undoEntry);
      editRecorded = true;
    }
    
    setIsApplying(true);
    try {
      const newBytes = await movePage(bytesToUse, index, index - 1);
      if (sourceOwnerRef.current.generation !== generation) return;
      const proxy = await reloadProxy(newBytes);
      if (!proxy) return;
      const embeddedAnnotations = await reparseEmbeddedAnnotations(proxy, newBytes);
      await persistRecovery({ data: newBytes, annotations: embeddedAnnotations });
      if (undoEntry && !editRecorded) recordEdit(undoEntry);
      setCurrentPageIndex(index - 1);
    } catch (err: any) {
      toast({ title: 'Move Failed', description: err.message, variant: 'destructive' });
    } finally {
      setIsApplying(false);
      operationInFlightRef.current = false;
    }
  };

  const handleMovePageDown = async (index: number) => {
    if (!pdfBytes || index >= numPages - 1 || !beginEditOperation()) return;
    const generation = sourceGeneration;
    const undoEntry = takeSnapshot();
    const bytesToUse = await flushAnnotationsToBytes();
    if (!bytesToUse || sourceOwnerRef.current.generation !== generation) {
      operationInFlightRef.current = false;
      return;
    }
    let editRecorded = false;
    if (undoEntry && bytesToUse !== undoEntry.bytes) {
      recordEdit(undoEntry);
      editRecorded = true;
    }
    
    setIsApplying(true);
    try {
      const newBytes = await movePage(bytesToUse, index, index + 1);
      if (sourceOwnerRef.current.generation !== generation) return;
      const proxy = await reloadProxy(newBytes);
      if (!proxy) return;
      const embeddedAnnotations = await reparseEmbeddedAnnotations(proxy, newBytes);
      await persistRecovery({ data: newBytes, annotations: embeddedAnnotations });
      if (undoEntry && !editRecorded) recordEdit(undoEntry);
      setCurrentPageIndex(index + 1);
    } catch (err: any) {
      toast({ title: 'Move Failed', description: err.message, variant: 'destructive' });
    } finally {
      setIsApplying(false);
      operationInFlightRef.current = false;
    }
  };

  const handleInsertPdf = async (afterIndex: number, file: File) => {
    if (!pdfBytes || !beginEditOperation()) return;
    const generation = sourceGeneration;
    const undoEntry = takeSnapshot();
    const bytesToUse = await flushAnnotationsToBytes();
    if (!bytesToUse || sourceOwnerRef.current.generation !== generation) {
      operationInFlightRef.current = false;
      return;
    }
    let editRecorded = false;
    if (undoEntry && bytesToUse !== undoEntry.bytes) {
      recordEdit(undoEntry);
      editRecorded = true;
    }
    
    setIsApplying(true);
    try {
      const insertBuffer = await file.arrayBuffer();
      const insertBytes = new Uint8Array(insertBuffer);
      const newBytes = await insertPdfBytes(bytesToUse, insertBytes, afterIndex);
      if (sourceOwnerRef.current.generation !== generation) return;
      const proxy = await reloadProxy(newBytes);
      if (!proxy) return;
      const embeddedAnnotations = await reparseEmbeddedAnnotations(proxy, newBytes);
      await persistRecovery({ data: newBytes, annotations: embeddedAnnotations });
      if (undoEntry && !editRecorded) recordEdit(undoEntry);
    } catch (err: any) {
      toast({ title: 'Insert Failed', description: err.message, variant: 'destructive' });
    } finally {
      setIsApplying(false);
      operationInFlightRef.current = false;
    }
  };

  // Saves
  const handleSaveAndClose = async (): Promise<boolean> => {
    if (!pdfBytes || !beginEditOperation()) return false;
    try {
      const finalBytes = await flushAnnotationsToBytes();
      if (!finalBytes) return false;

      const file = new File([finalBytes as any], fileName, { type: 'application/pdf' });
      await onSave(file, 'close');
      await clearPersistedRecovery();
      return true;
    } catch (error) {
      if (
        !(error instanceof DOMException && error.name === 'AbortError')
      ) {
        // The owning page reports upload/verification failures with the
        // provider-specific message. Keep the editor open and dirty.
        console.warn('PDF save did not complete', error);
      }
      return false;
    } finally {
      operationInFlightRef.current = false;
    }
  };

  const handlePrint = async (): Promise<void> => {
    if (!pdfBytes || isPrinting || isSaving || isApplying) return;
    setIsPrinting(true);
    try {
      const printableBytes =
        annotations.length > 0 ? await flushAnnotationsToBytes() : pdfBytes;
      if (!printableBytes) {
        throw new Error('The current PDF could not be prepared for printing.');
      }
      const blobUrl = URL.createObjectURL(
        new Blob([printableBytes as BlobPart], { type: 'application/pdf' }),
      );
      const frame = document.createElement('iframe');
      frame.setAttribute('aria-hidden', 'true');
      frame.style.position = 'fixed';
      frame.style.width = '1px';
      frame.style.height = '1px';
      frame.style.right = '0';
      frame.style.bottom = '0';
      frame.style.border = '0';
      const cleanup = () => {
        frame.remove();
        URL.revokeObjectURL(blobUrl);
      };
      frame.onload = () => {
        const printWindow = frame.contentWindow;
        if (!printWindow) {
          cleanup();
          toast({
            title: 'Print failed',
            description: 'The browser could not open the PDF print dialog.',
            variant: 'destructive',
          });
          return;
        }
        printWindow.onafterprint = cleanup;
        printWindow.focus();
        printWindow.print();
        window.setTimeout(cleanup, 60_000);
      };
      frame.src = blobUrl;
      document.body.appendChild(frame);
    } catch (error) {
      toast({
        title: 'Print failed',
        description:
          error instanceof Error ? error.message : 'The PDF could not be printed.',
        variant: 'destructive',
      });
    } finally {
      setIsPrinting(false);
    }
  };
  saveShortcutRef.current = () => {
    void handleSaveAndClose();
  };

  const requestClose = useCallback(() => {
    if (isSaving || isApplying || closeActionPending) return;
    if (!hasUnsavedChangesRef.current) {
      void onDiscardAndClose();
      return;
    }
    browserBackPendingRef.current = false;
    closeConfirmOpenRef.current = true;
    setCloseConfirmOpen(true);
  }, [closeActionPending, isApplying, isSaving, onDiscardAndClose]);

  useImperativeHandle(ref, () => ({ requestClose }), [requestClose]);

  const rearmBrowserBackGuard = () => {
    if (
      browserBackPendingRef.current &&
      hasUnsavedChangesRef.current &&
      !historyGuardActiveRef.current
    ) {
      window.history.pushState(
        { pdfUnsavedChangesGuard: sourceKey },
        '',
        window.location.href,
      );
      historyGuardActiveRef.current = true;
    }
    browserBackPendingRef.current = false;
  };

  const handleSaveFromCloseDialog = async (
    event: React.MouseEvent<HTMLButtonElement>,
  ) => {
    event.preventDefault();
    setCloseActionPending('save');
    try {
      const saved = await handleSaveAndClose();
      if (saved) {
        closeConfirmOpenRef.current = false;
        setCloseConfirmOpen(false);
      }
    } finally {
      setCloseActionPending(null);
    }
  };

  const handleDiscardAndClose = async () => {
    if (autosaveTimerRef.current) {
      clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    discardingRef.current = true;
    setCloseActionPending('discard');
    try {
      await clearPersistedRecovery();
      hasUnsavedChangesRef.current = false;
      setRecoveredUnsavedChanges(false);
      closeConfirmOpenRef.current = false;
      setCloseConfirmOpen(false);
      await onDiscardAndClose();
    } catch (error) {
      discardingRef.current = false;
      toast({
        title: 'Could not discard local changes',
        description:
          error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      setCloseActionPending(null);
    }
  };

  const ctx: PdfEditorContextType = {
    mode,
    lockedBy,
    fileName,
    activeTool,
    setActiveTool,
    currentPageIndex,
    setCurrentPageIndex,
    numPages,
    scale,
    setScale: (nextScale) => {
      setViewMode('custom');
      setScale(nextScale);
    },
    setFittedScale: setScale,
    viewMode,
    setViewMode,
    isSidebarOpen,
    setSidebarOpen,
    
    stampPreset,
    setStampPreset,
    highlightColor,
    setHighlightColor,
    highlightOpacity,
    setHighlightOpacity,
    flushAnnotations: async () => {
      if (!beginEditOperation()) return false;
      const generation = sourceGeneration;
      const undoEntry = annotations.length > 0 ? takeSnapshot() : null;
      try {
        const flushed = Boolean(await flushAnnotationsToBytes());
        if (
          flushed &&
          undoEntry &&
          sourceOwnerRef.current.generation === generation
        ) {
          recordEdit(undoEntry);
        }
        return flushed;
      } finally {
        operationInFlightRef.current = false;
      }
    },
    
    rotatePage: handleRotatePage,
    deletePage: handleDeletePage,
    movePageUp: handleMovePageUp,
    movePageDown: handleMovePageDown,
    insertPdf: handleInsertPdf,
    
    annotations,
    addAnnotation: (ann) => {
      setAnnotations(prev => [...prev, ann]);
      recordEdit({ kind: 'annotation', annotation: ann });
    },
    updateAnnotation: (id, updates) => {
      const entry = takeSnapshot();
      if (entry) recordEdit(entry);
      setAnnotations(prev =>
        prev.map(annotation =>
          annotation.id === id
            ? { ...annotation, ...updates, source: 'buffered' }
            : annotation,
        ),
      );
    },
    deleteAnnotation: (id) => {
      const entry = takeSnapshot();
      if (entry) recordEdit(entry);
      setAnnotations(prev =>
        prev.flatMap(annotation => {
          if (annotation.id !== id) return [annotation];
          return annotation.pdfObjectRef
            ? [{ ...annotation, deleted: true, source: 'buffered' as const }]
            : [];
        }),
      );
    },
    clearAnnotations: () => {
      const entry = annotations.length > 0 ? takeSnapshot() : null;
      if (entry) recordEdit(entry);
      setAnnotations(prev =>
        prev.flatMap(annotation =>
          annotation.pdfObjectRef
            ? [{ ...annotation, deleted: true, source: 'buffered' as const }]
            : [],
        ),
      );
    },

    undo: handleUndo,
    redo: handleRedo,
    canUndo: undoStack.length > 0,
    canRedo: redoStack.length > 0,
    
    isSaving,
    isApplying,
    isPrinting,
    onSaveAndClose: async () => {
      await handleSaveAndClose();
    },
    onPrint: handlePrint,
    
    setSplitDialogOpen
  };

  if (isLoading) {
    return (
      <div className="flex flex-col items-center justify-center h-full w-full bg-background border rounded-lg shadow-sm">
        <Spinner size="lg" className="mb-4 text-primary" />
        <p className="text-muted-foreground font-medium animate-pulse">Loading Document Canvas...</p>
      </div>
    );
  }

  if (!pdfBytes) {
    return (
      <div className="flex items-center justify-center h-full w-full bg-background border rounded-lg text-destructive">
        Failed to load PDF.
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full w-full bg-background overflow-hidden">
      <PdfRibbon ctx={ctx} />
      
      <div className="flex flex-1 overflow-hidden">
        <PdfSidebar ctx={ctx} pdfProxy={pdfProxy} />
        <PdfCanvas ctx={ctx} pdfProxy={pdfProxy} />
      </div>

      <PdfSplitDialog 
        open={splitDialogOpen} 
        onOpenChange={setSplitDialogOpen} 
        currentPdfBytes={pdfBytes} 
        numPages={numPages} 
        onSaveOutput={onSaveOutput} 
      />

      <AlertDialog
        open={closeConfirmOpen}
        onOpenChange={(open) => {
          if (closeActionPending) return;
          closeConfirmOpenRef.current = open;
          setCloseConfirmOpen(open);
          if (!open) rearmBrowserBackGuard();
        }}
      >
        <AlertDialogContent data-testid="dialog-unsaved-pdf-changes">
          <AlertDialogHeader>
            <AlertDialogTitle>Save changes before closing?</AlertDialogTitle>
            <AlertDialogDescription>
              This PDF has unsaved changes. Save them to Dropbox before
              returning to Documents, or discard them and close without
              updating the file.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              disabled={closeActionPending !== null}
              data-testid="button-cancel-close-pdf"
            >
              Cancel
            </AlertDialogCancel>
            <Button
              type="button"
              variant="outline"
              disabled={closeActionPending !== null}
              onClick={() => void handleDiscardAndClose()}
              data-testid="button-discard-pdf-changes"
            >
              {closeActionPending === 'discard' ? (
                <>
                  <Spinner className="mr-2" />
                  Discarding…
                </>
              ) : (
                'Discard changes'
              )}
            </Button>
            <AlertDialogAction
              disabled={closeActionPending !== null}
              onClick={(event) => void handleSaveFromCloseDialog(event)}
              data-testid="button-save-before-close"
            >
              {closeActionPending === 'save' ? (
                <>
                  <Spinner className="mr-2" />
                  Saving…
                </>
              ) : (
                'Save changes'
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
});
