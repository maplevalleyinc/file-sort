import { useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/spinner';
import { useToast } from '@/hooks/use-toast';
import { extractPages } from '../engine/pdf-engine';

export function PdfSplitDialog({ 
  open, 
  onOpenChange, 
  currentPdfBytes,
  numPages,
  onSaveOutput 
}: { 
  open: boolean; 
  onOpenChange: (open: boolean) => void;
  currentPdfBytes: Uint8Array | null;
  numPages: number;
  onSaveOutput: (file: File) => Promise<void>;
}) {
  const [startPage, setStartPage] = useState(1);
  const [endPage, setEndPage] = useState(numPages || 1);
  const [outputName, setOutputName] = useState('extracted.pdf');
  const [isProcessing, setIsProcessing] = useState(false);
  const { toast } = useToast();

  const handleSplit = async () => {
    if (!currentPdfBytes) return;
    if (startPage < 1 || endPage > numPages || startPage > endPage) {
      toast({ title: 'Invalid Range', description: 'Please enter a valid page range.', variant: 'destructive' });
      return;
    }
    
    setIsProcessing(true);
    try {
      // 0-based internally
      const newBytes = await extractPages(currentPdfBytes, startPage - 1, endPage - 1);
      
      const finalName = outputName.toLowerCase().endsWith('.pdf') ? outputName : `${outputName}.pdf`;
      const file = new File([newBytes as any], finalName, { type: 'application/pdf' });
      
      await onSaveOutput(file);
      onOpenChange(false);
    } catch (err: any) {
      toast({ title: 'Split Failed', description: err.message, variant: 'destructive' });
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Extract / Split Pages</DialogTitle>
          <DialogDescription>
            Extract a range of pages into a new PDF document.
          </DialogDescription>
        </DialogHeader>
        
        <div className="space-y-4 py-4">
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>Start Page (1-based)</Label>
              <Input 
                type="number" 
                min={1} 
                max={numPages} 
                value={startPage} 
                onChange={(e) => setStartPage(parseInt(e.target.value))} 
                disabled={isProcessing}
              />
            </div>
            <div className="space-y-2">
              <Label>End Page</Label>
              <Input 
                type="number" 
                min={1} 
                max={numPages} 
                value={endPage} 
                onChange={(e) => setEndPage(parseInt(e.target.value))} 
                disabled={isProcessing}
              />
            </div>
          </div>
          
          <div className="space-y-2">
            <Label>Output Filename</Label>
            <Input 
              value={outputName} 
              onChange={(e) => setOutputName(e.target.value)} 
              placeholder="e.g. extracted_pages.pdf"
              disabled={isProcessing}
            />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isProcessing}>
            Cancel
          </Button>
          <Button onClick={handleSplit} disabled={!outputName || isProcessing}>
            {isProcessing && <Spinner className="mr-2 h-4 w-4" />}
            Extract & Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
