import { useEffect, useState } from "react";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { useCfg } from "@/lib/cfg";
import { dm, type SearchStatus } from "@/lib/dm";
import { FolderSettings } from "@/pages/setup";

export default function SettingsPage({ onSaved }: { onSaved: () => Promise<void> }) {
  const { cfg } = useCfg();
  const { toast } = useToast();
  const [st, setSt] = useState<SearchStatus | null>(null);
  useEffect(() => { void dm.searchStatus().then(setSt).catch(() => {}); return dm.onSearchStatus(setSt); }, []);
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <div className="mx-auto max-w-2xl px-6 py-8">
        <h1 className="text-2xl font-bold">Settings</h1>
        <p className="mb-6 text-sm text-muted-foreground">These are for this computer only. FileSort {cfg.version}.</p>
        <FolderSettings initial={{ name: cfg.name, root: cfg.root, scanFolder: cfg.scanFolder }} submitLabel="Save settings"
          onDone={async () => { await onSaved(); toast({ title: "Settings saved" }); }} />
        <section className="mt-6 flex items-center gap-3 rounded-xl border bg-card p-5 text-sm shadow-sm">
          <div className="flex-1"><div className="mb-1 font-semibold">Updates</div><p className="text-muted-foreground">FileSort checks for new versions by itself and offers to restart when one is ready. You have version {cfg.version}.</p></div>
          <Button variant="outline" onClick={() => void dm.checkUpdate()}>Check now</Button>
        </section>
        <section className="mt-6 rounded-xl border bg-card p-5 text-sm shadow-sm">
          <div className="mb-1 font-semibold">Search inside PDFs</div>
          <p className="text-muted-foreground">
            {!st || st.state === "off" ? "Starts after the folder is set." :
              st.state === "ready" ? `Ready. ${st.files ?? ""} files and folders known. PDF text is read once and kept on this computer, so searching is instant.` :
              st.state === "scanning" ? "Looking through the folders…" :
              `Reading PDFs for the first time: ${st.done} of ${st.total}. You can keep working; searching gets more complete as it goes.`}
          </p>
          <p className="mt-2 text-muted-foreground">Words inside scans can only be found if ScanSnap made them searchable (its “searchable PDF” / text recognition setting).</p>
        </section>
      </div>
    </div>
  );
}
