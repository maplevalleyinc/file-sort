import React, { useRef } from 'react';
import {
  Save, Split,
  MousePointer2, Hand, PenTool, Highlighter, Type,
  RotateCw, Trash2, ArrowUp, ArrowDown, ZoomIn, ZoomOut,
  Stamp, PenLine, FileText, Plus, ChevronDown, Check,
  PanelLeftClose, PanelLeftOpen, Maximize2, MoveHorizontal,
  Undo2, Redo2, Scan, Printer
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Slider } from '@/components/ui/slider';
import { PdfEditorContextType } from '../types';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';

const HIGHLIGHT_COLORS = [
  { name: 'Cyan', value: '#00d9dc' },
  { name: 'Yellow', value: '#ffd84d' },
  { name: 'Green', value: '#62dc83' },
  { name: 'Pink', value: '#ff82bd' },
  { name: 'Orange', value: '#ff9f43' },
  { name: 'Blue', value: '#6fa8ff' },
] as const;

function ToolbarGroup({ children, className }: { children: React.ReactNode, className?: string }) {
  return (
    <div className={cn("flex items-center gap-0.5 shrink-0", className)}>
      {children}
    </div>
  );
}

function ToolbarButton({
  icon: Icon,
  label,
  title,
  active,
  onClick,
  disabled,
  className,
  showLabel = false,
  testId
}: {
  icon: React.ElementType;
  label?: string;
  title?: string;
  active?: boolean;
  onClick?: (e: React.MouseEvent) => void;
  disabled?: boolean;
  className?: string;
  showLabel?: boolean;
  testId?: string;
}) {
  const ariaLabel = title || label;

  return (
    <Button
      variant="ghost"
      size="sm"
      title={ariaLabel}
      aria-label={ariaLabel}
      data-testid={testId}
      className={cn(
        "flex items-center justify-center rounded-sm transition-colors focus-visible:ring-1 focus-visible:ring-primary focus-visible:outline-none shrink-0",
        "h-8 gap-1.5",
        showLabel ? "px-2.5" : "w-8 px-0",
        active
          ? "bg-primary/15 text-primary hover:bg-primary/20 hover:text-primary"
          : "text-foreground/80 hover:bg-muted hover:text-foreground",
        disabled && "opacity-40 cursor-not-allowed hover:bg-transparent hover:text-foreground/80",
        className
      )}
      onClick={onClick}
      disabled={disabled}
    >
      <Icon className={cn("h-4 w-4 shrink-0", active && "text-primary")} />
      {showLabel && label && <span className="text-xs font-medium leading-none">{label}</span>}
    </Button>
  );
}

export function PdfRibbon({ ctx }: { ctx: PdfEditorContextType }) {
  const {
    mode, activeTool, setActiveTool, scale, setScale,
    onSaveAndClose, onPrint, isSaving, isApplying, isPrinting,
    setSplitDialogOpen,
    currentPageIndex, numPages, stampPreset, isSidebarOpen,
    viewMode, setViewMode, canUndo, canRedo
  } = ctx;

  const isLocked = mode === 'locked';
  const isEdit = mode === 'edit';
  const mutationsDisabled = isSaving || isApplying || isPrinting || isLocked;

  const fileInputRef = useRef<HTMLInputElement>(null);

  const currentToolColor =
                           (activeTool === 'highlight' || activeTool === 'area-highlight') ? ctx.highlightColor :
                           activeTool === 'signature' ? '#000000' :
                           activeTool === 'text' ? '#2563eb' :
                           activeTool === 'stamp' ? '#008000' :
                           '#ef4444'; // pen default

  const currentToolWidth = activeTool === 'highlight' ? '14px' :
                           activeTool === 'signature' ? '3px' :
                           '2px'; // pen default

  const handleZoomChange = (newScale: number) => {
    setScale(Math.max(0.25, Math.min(5.0, newScale)));
  };

  return (
    <div className="flex flex-col w-full bg-card shrink-0 shadow-sm z-10 select-none border-b relative">
      {/* Top Status Bar (Super Compact) */}
      <div className="h-7 flex items-center justify-between px-3 bg-muted/30 border-b border-border/40">
        <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
          <FileText className="h-3.5 w-3.5 text-primary" />
          <span className="text-foreground font-semibold tracking-tight" data-testid="text-document-title">{ctx.fileName}</span>
          <span className="opacity-40">|</span>
          <span data-testid="text-page-info">Page {currentPageIndex + 1} of {numPages}</span>
        </div>
      </div>

      {/* Main Toolbar (Single Line) */}
      <div className="flex items-center h-12 px-2 gap-1 overflow-x-auto overflow-y-hidden no-scrollbar">
        {/* Document Group */}
        {isEdit && (
          <>
            <ToolbarGroup>
              <ToolbarButton
                icon={isSaving || isApplying ? Spinner : Save}
                label="Save"
                title="Save changes and close"
                showLabel
                onClick={onSaveAndClose}
                disabled={mutationsDisabled}
                testId="button-save"
              />
            </ToolbarGroup>

            <div className="w-px h-5 bg-border/60 mx-1 shrink-0" />

            <ToolbarGroup>
              <ToolbarButton icon={Undo2} title="Undo (Ctrl+Z)" disabled={mutationsDisabled || !canUndo} onClick={() => void ctx.undo()} testId="button-undo" />
              <ToolbarButton icon={Redo2} title="Redo (Ctrl+Y)" disabled={mutationsDisabled || !canRedo} onClick={() => void ctx.redo()} testId="button-redo" />
            </ToolbarGroup>

            <div className="w-px h-5 bg-border/60 mx-1 shrink-0" />
          </>
        )}

        <ToolbarGroup>
          <ToolbarButton
            icon={isPrinting ? Spinner : Printer}
            label="Print"
            title="Print PDF"
            showLabel
            onClick={() => void onPrint()}
            disabled={isSaving || isApplying || isPrinting}
            testId="button-print"
          />
        </ToolbarGroup>

        <div className="w-px h-5 bg-border/60 mx-1 shrink-0" />

        {/* View Group */}
        <ToolbarGroup>
          <ToolbarButton icon={isSidebarOpen ? PanelLeftClose : PanelLeftOpen} title="Thumbnails" active={isSidebarOpen} onClick={() => ctx.setSidebarOpen(!isSidebarOpen)} testId="button-thumbnails" />
          <ToolbarButton icon={Maximize2} title="Fit Page" active={viewMode === 'fit-page'} onClick={() => setViewMode('fit-page')} testId="button-fit-page" />
          <ToolbarButton icon={MoveHorizontal} title="Fit Width" active={viewMode === 'fit-width'} onClick={() => setViewMode('fit-width')} testId="button-fit-width" />

          <div className="flex items-center bg-muted/30 rounded-sm ml-1 px-0.5 border border-border/50 shrink-0">
            <ToolbarButton icon={ZoomOut} title="Zoom Out" onClick={() => handleZoomChange(scale - 0.25)} testId="button-zoom-out" className="h-7 w-7" />
            <span className="text-[11px] font-mono font-medium tabular-nums min-w-[40px] text-center" data-testid="text-zoom-level">
              {Math.round(scale * 100)}%
            </span>
            <ToolbarButton icon={ZoomIn} title="Zoom In" onClick={() => handleZoomChange(scale + 0.25)} testId="button-zoom-in" className="h-7 w-7" />
          </div>
        </ToolbarGroup>

        <div className="w-px h-5 bg-border/60 mx-1 shrink-0" />

        {/* Tools Group */}
        <ToolbarGroup>
          <ToolbarButton icon={MousePointer2} label="Select" showLabel active={activeTool === 'select'} onClick={() => setActiveTool('select')} testId="button-tool-select" />
          <ToolbarButton icon={Hand} label="Pan" showLabel active={activeTool === 'pan'} onClick={() => setActiveTool('pan')} testId="button-tool-pan" />
        </ToolbarGroup>

        {isEdit && (
          <>
            <div className="w-px h-5 bg-border/60 mx-1 shrink-0" />

            {/* Annotate Group */}
            <ToolbarGroup>
              <ToolbarButton icon={PenTool} title="Pen" active={activeTool === 'pen'} onClick={() => setActiveTool('pen')} testId="button-tool-pen" />
              <ToolbarButton icon={Highlighter} label="Highlight Text" showLabel active={activeTool === 'highlight'} onClick={() => setActiveTool('highlight')} testId="button-tool-highlight" />
              <ToolbarButton icon={Scan} label="Area" showLabel title="Highlight Area" active={activeTool === 'area-highlight'} onClick={() => setActiveTool('area-highlight')} testId="button-tool-area-highlight" />
              <ToolbarButton icon={Type} title="Text" active={activeTool === 'text'} onClick={() => setActiveTool('text')} testId="button-tool-text" />
              <ToolbarButton icon={PenLine} title="Signature" active={activeTool === 'signature'} onClick={() => setActiveTool('signature')} testId="button-tool-signature" />

              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    title="Stamp Settings"
                    data-testid="button-tool-stamp-dropdown"
                    className={cn(
                      "h-8 px-2.5 flex items-center gap-1.5 text-xs font-medium rounded-sm transition-colors focus-visible:ring-1 focus-visible:ring-primary focus-visible:outline-none shrink-0 ml-0.5",
                      activeTool === 'stamp' ? "bg-primary/15 text-primary hover:bg-primary/20 hover:text-primary" : "text-foreground/80 hover:bg-muted hover:text-foreground"
                    )}
                  >
                    <Stamp className={cn("h-4 w-4 shrink-0", activeTool === 'stamp' && "text-primary")} />
                    <span>Stamp</span>
                    <ChevronDown className="h-3 w-3 opacity-50 shrink-0" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem data-testid="menuitem-stamp-completed" onClick={() => { setActiveTool('stamp'); ctx.setStampPreset('COMPLETED'); }}>
                    COMPLETED {stampPreset === 'COMPLETED' && activeTool === 'stamp' && <Check className="ml-auto h-4 w-4" />}
                  </DropdownMenuItem>
                  <DropdownMenuItem data-testid="menuitem-stamp-approved" onClick={() => { setActiveTool('stamp'); ctx.setStampPreset('APPROVED'); }}>
                    APPROVED {stampPreset === 'APPROVED' && activeTool === 'stamp' && <Check className="ml-auto h-4 w-4" />}
                  </DropdownMenuItem>
                  <DropdownMenuItem data-testid="menuitem-stamp-needs-review" onClick={() => { setActiveTool('stamp'); ctx.setStampPreset('NEEDS REVIEW'); }}>
                    NEEDS REVIEW {stampPreset === 'NEEDS REVIEW' && activeTool === 'stamp' && <Check className="ml-auto h-4 w-4" />}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>

              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    title="Tool Format Settings"
                    data-testid="button-format-dropdown"
                    className="h-8 px-2.5 flex items-center gap-1.5 text-xs font-medium rounded-sm text-foreground/80 hover:bg-muted ml-0.5 focus-visible:ring-1 focus-visible:ring-primary focus-visible:outline-none shrink-0"
                  >
                    <div className="h-4 w-4 rounded-full border border-border shadow-sm flex items-center justify-center shrink-0" style={{ backgroundColor: currentToolColor }}>
                      <div className="bg-white/40 rounded-full" style={{ width: currentToolWidth, height: currentToolWidth }} />
                    </div>
                    <span>Format</span>
                    <ChevronDown className="h-3 w-3 opacity-50 shrink-0" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-64 p-3 text-sm">
                  {(activeTool === 'highlight' || activeTool === 'area-highlight') ? (
                    <>
                      <div className="flex items-center justify-between mb-2">
                        <p className="font-semibold">Highlight color</p>
                        <span className="text-[11px] font-mono text-muted-foreground">
                          {ctx.highlightColor.toUpperCase()}
                        </span>
                      </div>
                      <div
                        className="grid grid-cols-6 gap-2 mb-4"
                        data-testid="group-highlight-colors"
                      >
                        {HIGHLIGHT_COLORS.map(color => (
                          <button
                            key={color.value}
                            type="button"
                            title={color.name}
                            aria-label={`${color.name} highlight`}
                            data-testid={`button-highlight-color-${color.name.toLowerCase()}`}
                            onClick={() => ctx.setHighlightColor(color.value)}
                            className={cn(
                              "h-7 w-7 rounded-sm border-2 transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary",
                              ctx.highlightColor === color.value
                                ? "border-foreground shadow-sm"
                                : "border-transparent",
                            )}
                            style={{ backgroundColor: color.value }}
                          />
                        ))}
                      </div>
                      <div className="flex items-center justify-between mb-2">
                        <label
                          htmlFor="highlight-opacity"
                          className="text-xs font-medium"
                        >
                          Opacity
                        </label>
                        <span
                          className="text-xs font-mono tabular-nums"
                          data-testid="text-highlight-opacity"
                        >
                          {Math.round(ctx.highlightOpacity * 100)}%
                        </span>
                      </div>
                      <Slider
                        id="highlight-opacity"
                        min={25}
                        max={75}
                        step={5}
                        value={[Math.round(ctx.highlightOpacity * 100)]}
                        onValueChange={([value]) =>
                          ctx.setHighlightOpacity(value / 100)
                        }
                        data-testid="slider-highlight-opacity"
                        aria-label="Highlight opacity"
                      />
                      <div className="mt-4 rounded border bg-white p-2">
                        <div className="relative overflow-hidden text-xs font-semibold text-slate-900">
                          <span className="relative z-10">Highlight preview</span>
                          <span
                            className="absolute inset-0"
                            style={{
                              backgroundColor: ctx.highlightColor,
                              opacity: ctx.highlightOpacity,
                              mixBlendMode: 'multiply',
                            }}
                          />
                        </div>
                      </div>
                      <p className="text-[11px] leading-relaxed text-muted-foreground mt-3">
                        {activeTool === 'area-highlight'
                          ? 'Drag a box over any rectangular area. It does not detect or follow text.'
                          : 'Drag across text. The highlight snaps to the full letter height even when the pointer is slightly high or low.'}
                      </p>
                    </>
                  ) : (
                    <>
                      <p className="font-semibold mb-2">Tool format</p>
                      <p className="text-muted-foreground text-xs leading-relaxed mb-3">
                        Select Highlight to choose a marker color and opacity.
                      </p>
                      <div className="flex items-center justify-between text-xs p-2 bg-muted/50 rounded border">
                        <span>Current color</span>
                        <div className="flex items-center gap-2">
                          <div className="h-4 w-4 rounded-full border shadow-sm" style={{ backgroundColor: currentToolColor }} />
                          <span className="font-mono uppercase text-muted-foreground">{currentToolColor}</span>
                        </div>
                      </div>
                    </>
                  )}
                </PopoverContent>
              </Popover>
            </ToolbarGroup>

            <div className="w-px h-5 bg-border/60 mx-1 shrink-0" />

            {/* Page Group */}
            <ToolbarGroup>
              <input
                type="file"
                accept="application/pdf"
                className="hidden"
                ref={fileInputRef}
                disabled={mutationsDisabled}
                data-testid="input-insert-pdf"
                onChange={(e) => {
                  if (e.target.files?.[0]) {
                    ctx.insertPdf(currentPageIndex, e.target.files[0]);
                    e.target.value = '';
                  }
                }}
              />
              <ToolbarButton icon={Plus} title="Insert PDF" disabled={mutationsDisabled} onClick={() => fileInputRef.current?.click()} testId="button-page-insert" />
              <ToolbarButton icon={Trash2} title="Delete Page" className="text-destructive hover:bg-destructive/10 hover:text-destructive" disabled={mutationsDisabled || numPages <= 1} onClick={() => ctx.deletePage(currentPageIndex)} testId="button-page-delete" />
              <ToolbarButton icon={RotateCw} title="Rotate Page Right" disabled={mutationsDisabled} onClick={() => ctx.rotatePage(currentPageIndex, 90)} testId="button-page-rotate" />
              <ToolbarButton icon={ArrowUp} title="Move Page Up" disabled={mutationsDisabled || currentPageIndex === 0} onClick={() => ctx.movePageUp(currentPageIndex)} testId="button-page-up" />
              <ToolbarButton icon={ArrowDown} title="Move Page Down" disabled={mutationsDisabled || currentPageIndex === numPages - 1} onClick={() => ctx.movePageDown(currentPageIndex)} testId="button-page-down" />
            </ToolbarGroup>

            <div className="w-px h-5 bg-border/60 mx-1 shrink-0" />

            {/* Organize Group */}
            <ToolbarGroup>
              <ToolbarButton icon={Split} label="Split" showLabel onClick={async () => { if (await ctx.flushAnnotations()) setSplitDialogOpen(true); }} disabled={mutationsDisabled} testId="button-organize-split" />
            </ToolbarGroup>
          </>
        )}
      </div>
    </div>
  );
}
