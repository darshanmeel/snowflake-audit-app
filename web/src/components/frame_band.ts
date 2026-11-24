// web/src/components/frame_band.ts -- where a page's headline goes: PageIntro draws into the frame's band
// when there is one. Apart from frame.tsx so primitives.tsx can read it without importing the shell.
import React from "react";

export const BandSlot = React.createContext<HTMLElement | null>(null);
