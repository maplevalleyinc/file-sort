import { useCallback, useEffect, useState } from "react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/toaster";
import { dm, type Cfg } from "@/lib/dm";
import { NavContext, type Route } from "@/lib/nav";
import { AppLayout } from "@/components/layout";
import SetupPage from "@/pages/setup";
import DocumentsPage from "@/pages/documents";
import ScansPage from "@/pages/scans";
import EditorPage from "@/pages/editor";
import BlankPage from "@/pages/blank";
import ActivityPage from "@/pages/activity";
import SettingsPage from "@/pages/settings";
import { CfgContext } from "@/lib/cfg";
import { UpdateBanner } from "@/components/update-banner";

// a PDF window: "#pdf={loc, rel}"
const pdfTarget = (() => { try { const m = /^#pdf=(.+)$/.exec(location.hash); return m ? JSON.parse(decodeURIComponent(m[1])) as { loc: "root" | "scan"; rel: string } : null; } catch { return null; } })();

export default function App() {
  const [cfg, setCfg] = useState<Cfg | null | undefined>(undefined);
  const [route, setRoute] = useState<Route>(() => {
    try { const f = sessionStorage.getItem("dm:folder"); return { page: "docs", folder: f || "" }; } catch { return { page: "docs" }; }
  });
  const reloadCfg = useCallback(async () => setCfg(await dm.cfg()), []);
  useEffect(() => { void reloadCfg(); }, [reloadCfg]);
  const go = useCallback((r: Route) => { setRoute(r); if (r.page === "docs") try { sessionStorage.setItem("dm:folder", r.folder || ""); } catch {} }, []);

  if (cfg === undefined) return null;
  let body;
  if (cfg && pdfTarget) body = <EditorPage loc={pdfTarget.loc} rel={pdfTarget.rel} back={{ page: "docs" }} standalone />;
  else if (!cfg) body = <SetupPage onDone={reloadCfg} />;
  else if (route.page === "edit") body = <EditorPage key={route.loc + route.rel} loc={route.loc} rel={route.rel} back={route.back} />;
  else if (route.page === "blank") body = <BlankPage folder={route.folder} back={route.back} />;
  else body = (
    <AppLayout>
      {route.page === "docs" && <DocumentsPage folder={route.folder || ""} />}
      {route.page === "scans" && <ScansPage />}
      {route.page === "activity" && <ActivityPage />}
      {route.page === "settings" && <SettingsPage onSaved={reloadCfg} />}
    </AppLayout>
  );
  return (
    <CfgContext.Provider value={{ cfg: cfg as Cfg, reload: reloadCfg }}>
      <NavContext.Provider value={{ route, go }}>
        <TooltipProvider>
          {body}
          <UpdateBanner />
          <Toaster />
        </TooltipProvider>
      </NavContext.Provider>
    </CfgContext.Provider>
  );
}
