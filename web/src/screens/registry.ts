// web/src/screens/registry.ts -- the redesigned screens, by topic. A file `<topic>.screen.tsx` in this folder
// exports `screen` (or one file per area exports `screens`); its parts take the place of the topic's old pages, and `replaces` says where each old page
// went, so every saved link still lands. Nothing else has to be edited to add one.
import type React from "react";
import type { Filters, Finding, GoToFn, Meta } from "../types";

export interface ScreenProps {
  filters: Filters; meta: Meta | null; role: string; goTo: GoToFn;
  findings: Finding[]; findingsById: Record<string, Finding>;
}
export interface ScreenPart { key: string; label: string; View: React.ComponentType<ScreenProps>; /** The roles whose menu lists it. */ roles?: string[]; /** The keys of the parts it joins beside its own. */ was?: string[]; /** The checks it is made of, for the cards of the Overview. */ ids?: string[] }
export interface Screen {
  topic: string;
  /** The first is the main tab. */
  parts: ScreenPart[];
  /** Old part key ("warehouses.idle") -> the key of the part that has it now; one not named opens the main tab. */
  replaces?: Record<string, string>;
  /** Old part keys that stay listed until their new home is built. */
  keeps?: string[];
}

export const SCREENS: Record<string, Screen> = {};
export function registerScreen(s: Screen) { SCREENS[s.topic] = s; }
