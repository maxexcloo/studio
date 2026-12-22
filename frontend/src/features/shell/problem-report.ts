import { createSignal } from "solid-js";

import { desktop, standalone, touchOnly } from "../../lib/viewport";

export type ProblemContext = {
  screen: string;
  route: string;
  build: string;
  device: string;
  target?: string;
};

type MarkedProblem = ProblemContext & {
  id: number;
  note: string;
  markedAt: number;
};

export type ViewportInfo = {
  desktop: boolean;
  standalone: boolean;
  touchOnly: boolean;
  width: number;
  height: number;
  dpr: number;
};

export const currentViewport = (): ViewportInfo => ({
  desktop: desktop(),
  dpr: window.devicePixelRatio,
  height: window.innerHeight,
  standalone,
  touchOnly,
  width: window.innerWidth,
});

// Session-only signals: never persisted across reloads or accounts.
const [problemUILoaded, setProblemUILoaded] = createSignal(false);
const [reportOpen, setReportOpen] = createSignal(false);
const [reviewMode, setReviewMode] = createSignal(false);
const [markedProblems, setMarkedProblems] = createSignal<MarkedProblem[]>([]);
let nextMark = 0;

export { markedProblems, problemUILoaded, reportOpen, reviewMode, setReportOpen };

export const openReportProblem = () => {
  setProblemUILoaded(true);
  setReportOpen(true);
};

export const startReviewMode = () => {
  setProblemUILoaded(true);
  setReportOpen(false);
  setReviewMode(true);
};

export const exitReviewMode = () => {
  setReviewMode(false);
  setMarkedProblems([]);
};

export const addMarkedProblem = (context: ProblemContext, note: string) => {
  setMarkedProblems((list) => [
    ...list,
    { ...context, id: ++nextMark, note: note.trim(), markedAt: Date.now() },
  ]);
};

export const removeMarkedProblem = (id: number) => {
  setMarkedProblems((list) => list.filter((item) => item.id !== id));
};

const SCREEN_NAMES: Record<string, string> = {
  audio: "Audio",
  chat: "Chat",
  compare: "Compare",
  create: "Create",
  dream: "Dream",
  images: "Images",
  iterate: "Iterate",
  library: "Library",
  settings: "Settings",
  videos: "Videos",
};

const MEDIA_TARGETS: Record<string, string> = {
  audio: "audio",
  images: "image",
  videos: "video",
};

const titleSegment = (segment: string) =>
  segment
    .split("-")
    .filter(Boolean)
    .map((part) => part[0]!.toUpperCase() + part.slice(1))
    .join(" ");

/** Strips query strings and hashes and derives a safe screen label and optional route target. */
export function describeRoute(rawPath: string): { route: string; screen: string; target?: string } {
  const route = (rawPath.split(/[?#]/)[0] || "/").replace(/\/+$/, "") || "/";
  const segments = route.slice(1).split("/").filter(Boolean);
  const head = segments[0] ?? "";
  const second = segments[1];
  const base = SCREEN_NAMES[head];
  if (!base) return { route, screen: "Studio" };
  if (second && MEDIA_TARGETS[head]) {
    return { route, screen: `${base} · Viewer`, target: `${MEDIA_TARGETS[head]}:${second}` };
  }
  if (second && (head === "settings" || head === "library")) {
    return { route, screen: `${base} · ${titleSegment(second)}` };
  }
  if (second && (head === "compare" || head === "create" || head === "chat")) {
    return { route, screen: base, target: `${head}:${second}` };
  }
  if (second && head === "dream") {
    return { route, screen: base, target: `dream:${segments.slice(1).join("/")}` };
  }
  return { route, screen: base };
}

/** Captures current route, screen, build and viewport without prompts, query params or account data. */
export function captureContext(
  pathname: string,
  build: string,
  viewport: ViewportInfo,
): ProblemContext {
  const { route, screen, target } = describeRoute(pathname);
  const device = [
    viewport.desktop ? "Desktop" : "Phone",
    `${viewport.width}×${viewport.height} @${viewport.dpr}x`,
    viewport.standalone ? "Installed" : "",
    viewport.touchOnly ? "Touch" : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    build: build.trim() || "dev",
    device,
    route,
    screen,
    ...(target ? { target } : {}),
  };
}
