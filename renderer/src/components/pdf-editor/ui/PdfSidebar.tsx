import { PdfEditorContextType } from '../types';
import { useEffect, useRef, useState } from 'react';
import type * as pdfjsLib from 'pdfjs-dist';
import { PanelLeftClose } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';

function Thumbnail({ 
  index, 
  isActive, 
  pdfProxy,
  onThumbnailClick
}: { 
  index: number; 
  isActive: boolean; 
  pdfProxy: pdfjsLib.PDFDocumentProxy;
  onThumbnailClick: (index: number) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [shouldRender, setShouldRender] = useState(isActive || index < 4);
  
  useEffect(() => {
    if (isActive && containerRef.current) {
      containerRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [isActive]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof IntersectionObserver === 'undefined') {
      setShouldRender(true);
      return;
    }
    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(entry => entry.isIntersecting)) setShouldRender(true);
      },
      { rootMargin: '320px 0px' },
    );
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!shouldRender) return;
    let active = true;
    let renderTask: pdfjsLib.RenderTask | null = null;
    const renderThumb = async () => {
      if (!canvasRef.current) return;
      try {
        const page = await pdfProxy.getPage(index + 1);
        const viewport = page.getViewport({ scale: 0.2 });
        const canvas = canvasRef.current;
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        const context = canvas.getContext('2d');
        if (context && active) {
          renderTask = page.render({
            canvasContext: context,
            viewport,
            canvas,
          });
          await renderTask.promise;
        }
      } catch (e) {
        if (
          typeof e !== 'object' ||
          e === null ||
          !('name' in e) ||
          e.name !== 'RenderingCancelledException'
        ) {
          console.warn(`Could not render thumbnail for page ${index + 1}`, e);
        }
      }
    };
    void renderThumb();
    return () => {
      active = false;
      renderTask?.cancel();
    };
  }, [index, pdfProxy, shouldRender]);

  return (
    <div 
      ref={containerRef}
      className={`group relative p-1 rounded-md transition-all duration-200 cursor-pointer ${
        isActive ? 'bg-primary/10 shadow-[inset_0_0_0_1px_hsl(var(--primary))]' : 'hover:bg-muted/60'
      }`}
      onClick={() => onThumbnailClick(index)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onThumbnailClick(index);
        }
      }}
      role="button"
      tabIndex={0}
      aria-label={`Go to page ${index + 1}`}
      aria-current={isActive ? "page" : undefined}
    >
      <div className={`text-[9px] font-medium mb-1 text-center transition-colors ${isActive ? 'text-primary' : 'text-muted-foreground group-hover:text-foreground'}`}>
        {index + 1}
      </div>
      <div className={`bg-white rounded-[4px] flex items-center justify-center overflow-hidden aspect-[1/1.414] transition-all duration-200 ${isActive ? 'shadow-sm ring-1 ring-primary/20' : 'shadow-sm ring-1 ring-border group-hover:ring-border/80'}`}>
        <canvas ref={canvasRef} className="max-w-full max-h-full object-contain" />
      </div>
    </div>
  );
}

export function PdfSidebar({ ctx, pdfProxy }: { ctx: PdfEditorContextType; pdfProxy: pdfjsLib.PDFDocumentProxy | null }) {
  if (!pdfProxy || !ctx.isSidebarOpen) return null;

  return (
    <div className="w-28 border-r bg-sidebar flex flex-col h-full shrink-0 shadow-[1px_0_12px_rgba(0,0,0,0.03)] z-10 transition-all duration-300 ease-in-out">
      <div className="px-2 py-1.5 border-b border-sidebar-border bg-sidebar text-xs font-medium flex items-center justify-between">
        <span className="pl-1 text-sidebar-foreground/80">Pages</span>
        <Button
          variant="ghost"
          size="icon"
          className="h-6 w-6 text-sidebar-foreground/60 hover:text-sidebar-foreground hover:bg-sidebar-foreground/10 transition-colors rounded-md"
          title="Collapse thumbnails"
          aria-label="Collapse thumbnails"
          onClick={() => ctx.setSidebarOpen(false)}
        >
          <PanelLeftClose className="h-3.5 w-3.5" />
        </Button>
      </div>
      <ScrollArea className="flex-1 px-1.5 pt-2 pb-4">
        <div className="space-y-2">
          {Array.from({ length: ctx.numPages }).map((_, i) => (
            <Thumbnail 
              key={`${i}-${pdfProxy.fingerprints?.[0] || i}`} // force re-render on doc change
              index={i} 
              isActive={ctx.currentPageIndex === i} 
              pdfProxy={pdfProxy}
              onThumbnailClick={(index) => {
                ctx.setCurrentPageIndex(index);
                // The actual scroll will be handled by PdfCanvas listening to currentPageIndex changes.
              }}
            />
          ))}
        </div>
      </ScrollArea>
    </div>
  );
}
