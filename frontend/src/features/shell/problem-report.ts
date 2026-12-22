import { createSignal } from "solid-js";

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
