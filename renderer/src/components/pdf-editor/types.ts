import { Annotation, StampPreset } from './engine/pdf-engine';

export type PdfEditorProps = {
  fileId: string;
  fileName: string;
  revision: string;
  recoveryScope: string;
  sourceUrl: string;
  mode: 'view' | 'edit' | 'locked';
  lockedBy?: string;
  isSaving: boolean;
  onSave: (file: File, mode: 'progress' | 'close') => Promise<void>;
  onSaveOutput: (file: File) => Promise<void>;
  onDiscardAndClose: () => void | Promise<void>;
  initialAnnotations?: Annotation[];
  initialActiveTool?: ActiveTool;
};

export type PdfEditorHandle = {
  requestClose: () => void;
};

export type ActiveTool =
  | 'select'
  | 'pan'
  | 'pen'
  | 'highlight'
  | 'area-highlight'
  | 'text'
  | 'signature'
  | 'stamp';
export type PdfViewMode = 'fit-page' | 'fit-width' | 'custom';

export type PdfEditorContextType = {
  mode: 'view' | 'edit' | 'locked';
  lockedBy?: string;
  fileName: string;
  activeTool: ActiveTool;
  setActiveTool: (tool: ActiveTool) => void;
  currentPageIndex: number;
  setCurrentPageIndex: (index: number) => void;
  numPages: number;
  scale: number;
  setScale: (scale: number) => void;
  setFittedScale: (scale: number) => void;
  viewMode: PdfViewMode;
  setViewMode: (mode: PdfViewMode) => void;

  isSidebarOpen: boolean;
  setSidebarOpen: (open: boolean) => void;

  stampPreset: StampPreset;
  setStampPreset: (preset: StampPreset) => void;
  highlightColor: string;
  setHighlightColor: (color: string) => void;
  highlightOpacity: number;
  setHighlightOpacity: (opacity: number) => void;

  // Document Operations
  rotatePage: (index: number, angle: number) => Promise<void>;
  deletePage: (index: number) => Promise<void>;
  movePageUp: (index: number) => Promise<void>;
  movePageDown: (index: number) => Promise<void>;
  insertPdf: (afterIndex: number, file: File) => Promise<void>;
  
  // Annotations
  annotations: Annotation[];
  addAnnotation: (ann: Annotation) => void;
  updateAnnotation: (id: string, updates: Partial<Annotation>) => void;
  deleteAnnotation: (id: string) => void;
  clearAnnotations: () => void;
  flushAnnotations: () => Promise<boolean>;

  // History
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  canUndo: boolean;
  canRedo: boolean;
  
  // Workflow
  isSaving: boolean;
  isApplying: boolean;
  isPrinting: boolean;
  onSaveAndClose: () => Promise<void>;
  onPrint: () => Promise<void>;
  
  // Dialogs
  setSplitDialogOpen: (open: boolean) => void;
};
