import { store } from "@tarve/core";

/** The app button being dragged along the dock (reorder.ts). By itself: the bar's edge reads it (dock/wave-window.tsx), which reorder.ts's own imports lead back to. */
export const appDrag = store({ instance: "", source: "", over: "" });
