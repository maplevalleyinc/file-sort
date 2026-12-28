import { useEffect, useState } from "react";
import { Download, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { dm, type UpdateStatus } from "@/lib/dm";

// "A new version is ready" card, bottom left, on every screen
export function UpdateBanner() {
  const { toast } = useToast();
  const [st, setSt] = useState<UpdateStatus | null>(null);
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => dm.onUpdate(s => {
    if (s.state === "keySaved") toast({ title: "✓ The update key works and is saved", duration: 5000 });
    else if (s.state === "none") toast({ title: "FileSort is up to date", description: `You have version ${s.version}.` });
    else if (s.state === "error") toast({ title: "Couldn't check for updates", description: s.message, variant: "destructive" });
    else if (s.state === "downloading") toast({ title: `Downloading FileSort ${s.version}…` });
    else if (s.state === "ready") { setSt(s); setHidden(false); }
  }), [toast]);
  if (!st || st.state !== "ready" || hidden) return null;
  return (
    <div className="fixed bottom-4 left-20 z-50 w-80 rounded-xl border bg-card p-4 shadow-xl">
      <button className="absolute right-2 top-2 text-muted-foreground hover:text-foreground" onClick={() => setHidden(true)} title="Later"><X className="h-4 w-4" /></button>
      <div className="flex items-center gap-2 font-semibold"><Download className="h-4 w-4 text-primary" />FileSort {st.version} is ready</div>
      <p className="mt-1 text-sm text-muted-foreground">It takes a few seconds and reopens by itself. Save anything you're working on first.</p>
      <div className="mt-3 flex gap-2">
        <Button size="sm" disabled={busy} onClick={async () => { setBusy(true); await dm.installUpdate().catch(() => setBusy(false)); }}>{busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}Restart to update</Button>
        <Button size="sm" variant="ghost" onClick={() => setHidden(true)}>Later</Button>
      </div>
    </div>
  );
}
