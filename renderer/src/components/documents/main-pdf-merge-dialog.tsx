import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, FileText, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { useToast } from "@/hooks/use-toast";

export type MainMergePdf = {
  id: string;
  name: string;
  size: number;
  version?: string;
};

const MAX_MERGE_BYTES = 150 * 1024 * 1024;

export function MainPdfMergeDialog({
  open,
  onOpenChange,
  selectedPdfs,
  onSelectionChange,
  loadPdfBytes,
  saveOutput,
  onSuccess,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  selectedPdfs: MainMergePdf[];
  onSelectionChange: (pdfs: MainMergePdf[]) => void;
  loadPdfBytes: (pdf: MainMergePdf) => Promise<Uint8Array>;
  saveOutput: (file: File) => Promise<void>;
  onSuccess: () => void;
}) {
  const [outputName, setOutputName] = useState("merged.pdf");
  const [isProcessing, setIsProcessing] = useState(false);
  const { toast } = useToast();

  useEffect(() => {
    if (!open) setOutputName("merged.pdf");
  }, [open]);

  const move = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= selectedPdfs.length) return;
    const next = [...selectedPdfs];
    [next[index], next[target]] = [next[target], next[index]];
    onSelectionChange(next);
  };

  const handleMerge = async () => {
    const trimmedName = outputName.trim();
    if (selectedPdfs.length < 2 || !trimmedName) return;
    setIsProcessing(true);
    try {
      if (
        trimmedName === "." ||
        trimmedName === ".." ||
        /[<>:"/\\|?*\u0000-\u001f]/.test(trimmedName)
      ) {
        throw new Error(
          "Choose a filename without slashes or special filename characters.",
        );
      }
      const totalInputSize = selectedPdfs.reduce(
        (total, pdf) => total + pdf.size,
        0,
      );
      if (totalInputSize > MAX_MERGE_BYTES) {
        throw new Error(
          "The selected PDFs are larger than the 150 MB merge limit.",
        );
      }
      const orderedBytes: Uint8Array[] = [];
      let actualInputSize = 0;
      for (const pdf of selectedPdfs) {
        const bytes = await loadPdfBytes(pdf);
        actualInputSize += bytes.byteLength;
        if (actualInputSize > MAX_MERGE_BYTES) {
          throw new Error(
            "The selected PDFs are larger than the 150 MB merge limit.",
          );
        }
        if (
          bytes.byteLength < 5 ||
          new TextDecoder("ascii").decode(bytes.subarray(0, 5)) !== "%PDF-"
        ) {
          throw new Error(`${pdf.name} is not a valid PDF.`);
        }
        orderedBytes.push(bytes);
      }
      // Loaded on demand so the documents grid chunk stays free of the PDF
      // engine; it only downloads when a merge actually runs.
      const { appendMergePdfs } = await import(
        "@/components/pdf-editor/engine/pdf-engine"
      );
      const mergedBytes = await appendMergePdfs(
        orderedBytes[0],
        orderedBytes.slice(1),
      );
      if (mergedBytes.byteLength > MAX_MERGE_BYTES) {
        throw new Error("The merged PDF is larger than the 150 MB limit.");
      }
      const finalName = trimmedName.toLocaleLowerCase().endsWith(".pdf")
        ? trimmedName
        : `${trimmedName}.pdf`;
      const file = new File([mergedBytes as BlobPart], finalName, {
        type: "application/pdf",
      });
      await saveOutput(file);
      onOpenChange(false);
      onSuccess();
    } catch (error) {
      toast({
        title: "Merge failed",
        description:
          error instanceof Error
            ? error.message
            : "The selected PDFs could not be merged.",
        variant: "destructive",
      });
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!isProcessing) onOpenChange(nextOpen);
      }}
    >
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Merge selected PDFs</DialogTitle>
          <DialogDescription>
            PDFs are combined from 1 to {selectedPdfs.length}. Originals are
            not changed.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-2">
            <Label>Page order</Label>
            <div className="max-h-64 space-y-1 overflow-y-auto rounded-md border p-2">
              {selectedPdfs.map((pdf, index) => (
                <div
                  key={pdf.id}
                  className="flex items-center gap-2 rounded-sm bg-muted/50 px-2 py-1.5"
                >
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground">
                    {index + 1}
                  </span>
                  <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate text-sm" title={pdf.name}>
                    {pdf.name}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7"
                    onClick={() => move(index, -1)}
                    disabled={isProcessing || index === 0}
                    aria-label={`Move ${pdf.name} earlier`}
                  >
                    <ArrowUp className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7"
                    onClick={() => move(index, 1)}
                    disabled={isProcessing || index === selectedPdfs.length - 1}
                    aria-label={`Move ${pdf.name} later`}
                  >
                    <ArrowDown className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7 text-destructive hover:text-destructive"
                    onClick={() =>
                      onSelectionChange(
                        selectedPdfs.filter((candidate) => candidate.id !== pdf.id),
                      )
                    }
                    disabled={isProcessing || selectedPdfs.length <= 2}
                    aria-label={`Remove ${pdf.name}`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="main-merge-output-name">Output filename</Label>
            <Input
              id="main-merge-output-name"
              value={outputName}
              onChange={(event) => setOutputName(event.target.value)}
              disabled={isProcessing}
              data-testid="input-main-merge-output-name"
            />
          </div>
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={isProcessing}
          >
            Cancel
          </Button>
          <Button
            type="button"
            onClick={() => void handleMerge()}
            disabled={
              isProcessing ||
              selectedPdfs.length < 2 ||
              outputName.trim().length === 0
            }
            data-testid="button-confirm-main-merge"
          >
            {isProcessing && <Spinner className="mr-2 h-4 w-4" />}
            Merge &amp; Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}