// A small page switcher: the program has a handful of screens and no web addresses to keep.
import { createContext, useContext } from "react";
import type { Loc } from "./dm";
export type Route =
  | { page: "docs"; folder?: string }
  | { page: "scans" }
  | { page: "edit"; loc: Loc; rel: string; back: Route }
  | { page: "blank"; folder: string; back: Route }
  | { page: "activity" }
  | { page: "settings" };
export const NavContext = createContext<{ route: Route; go: (r: Route) => void }>({ route: { page: "docs" }, go: () => {} });
export const useNav = () => useContext(NavContext);
