// web/src/screens/index.ts -- loads every screen in this folder (registry.ts says what one is).
import { registerScreen } from "./registry";
import type { Screen } from "./registry";

Object.values(import.meta.glob("./*.screen.tsx", { eager: true }) as Record<string, { screen?: Screen; screens?: Screen[] }>).forEach((m) => [...(m.screen ? [m.screen] : []), ...(m.screens || [])].forEach(registerScreen));
