import { createContext, useContext } from "react";
import type { Cfg } from "./dm";
export const CfgContext = createContext<{ cfg: Cfg; reload: () => Promise<void> }>({ cfg: null as unknown as Cfg, reload: async () => {} });
export const useCfg = () => useContext(CfgContext);
