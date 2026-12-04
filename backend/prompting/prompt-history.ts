import { galleryItems } from "../gallery/store.ts";
import { dataDir } from "../persistence/data-dir.ts";
import {
  ownerDocumentName,
  readRuntimeDocument,
  writeRuntimeDocument,
} from "../persistence/runtime.ts";

/**
 * Prompts you generated with, newest first, kept per account in studio.sqlite
 * (`prompt-history:<key>`, `negative-prompt-history:<key>`) so every device sees the same list.
 * A prompt used again moves to the top instead of appearing twice; liked ones stay no matter how
 * many follow.
 *
 * It can be turned off (Settings › Preferences): then nothing new is kept and
 * the recent ones are forgotten; liked prompts stay until unliked.
 */

export const historyLimit = 500;
const likedLimit = 200;
const maxPromptLength = 8000;

type PromptEntry = { text: string; at: string; uses: number; liked?: true };
type StoredPromptEntry = { text?: unknown; at?: string; uses?: unknown; pinned?: unknown };
type StoredHistory = { enabled?: boolean; entries?: StoredPromptEntry[] } | StoredPromptEntry[];
type HistoryKind = "positive" | "negative";
type SeedItem = { prompt?: string; negative?: string; status?: string; createdAt?: string };

/** Two prompts are the same when they only differ in spacing or case. */
export function promptKey(text: unknown = "") {
  return String(text || "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function cleanText(text: unknown = "") {
  return String(text || "")
    .trim()
    .slice(0, maxPromptLength);
}

function cleanEntries(value: StoredHistory) {
  const list = Array.isArray(value) ? value : Array.isArray(value.entries) ? value.entries : [];
  const seen = new Set<string>();
  const entries: PromptEntry[] = [];
  for (const raw of list) {
    const text = cleanText(raw?.text);
    const key = promptKey(text);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const at = raw?.at || "";
    entries.push({
      text,
      at: new Date(Number.isFinite(Date.parse(at)) ? at : 0).toISOString(),
      uses: Math.max(0, Math.floor(Number(raw?.uses) || 0)),
      // Stored as `pinned`, which predates Like.
      ...(raw?.pinned ? { liked: true } : {}),
    });
  }
  return capEntries(entries);
}

/** Newest first; at most `historyLimit` unliked and `likedLimit` liked. */
function capEntries(entries: PromptEntry[]) {
  const sorted = [...entries].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  let liked = 0;
  let recent = 0;
  return sorted.filter((entry) =>
    entry.liked ? (liked += 1) <= likedLimit : (recent += 1) <= historyLimit,
  );
}

/** The list with `text` used once more at `at`. */
export function addPrompt(
  entries: PromptEntry[],
  text: string | undefined,
  at: number | Date = new Date(),
) {
  const clean = cleanText(text);
  const key = promptKey(clean);
  if (!key) return entries;
  const previous = entries.find((entry) => promptKey(entry.text) === key);
  const next: PromptEntry = {
    text: clean,
    at: new Date(at).toISOString(),
    uses: (previous?.uses || 0) + 1,
    ...(previous?.liked ? { liked: true } : {}),
  };
  return capEntries([next, ...entries.filter((entry) => entry !== previous)]);
}

function createHistory(
  field: "prompt" | "negative",
  documentName: string,
  initiallyEnabled: () => boolean,
  initialSeedItems: () => SeedItem[],
) {
  let cache: PromptEntry[] | null = null;
  let enabled = true;

  /**
   * The saved list. The very first time there is none, it starts from the
   * prompts already in the gallery, so the list is useful from day one.
   */
  function loadPromptHistory() {
    if (cache) return cache;
    const saved = readRuntimeDocument(dataDir, documentName) as StoredHistory | null;
    if (saved) {
      enabled = Array.isArray(saved) || saved.enabled !== false;
      cache = cleanEntries(saved);
    } else {
      enabled = initiallyEnabled();
      let entries: PromptEntry[] = [];
      const seeds = (enabled ? initialSeedItems() : [])
        .filter((item) => item?.[field] && item.status === "done")
        .sort((a, b) => Date.parse(a.createdAt || "0") - Date.parse(b.createdAt || "0"));
      for (const item of seeds)
        entries = addPrompt(entries, item[field], Date.parse(item.createdAt || "") || Date.now());
      cache = entries;
      if (entries.length) save();
    }
    return cache;
  }

  function save() {
    writeRuntimeDocument(dataDir, documentName, {
      version: 1,
      enabled,
      // Stored as `pinned`, which predates Like.
      entries: (cache || []).map(({ liked, ...entry }) =>
        liked ? { ...entry, pinned: true } : entry,
      ),
    });
  }

  function promptHistoryEnabled() {
    loadPromptHistory();
    return enabled;
  }

  /** Turning it off forgets the recent prompts (liked ones stay) and keeps no new ones. */
  function setPromptHistoryEnabled(on: boolean) {
    const entries = loadPromptHistory();
    enabled = Boolean(on);
    cache = enabled ? entries : entries.filter((entry) => entry.liked);
    save();
    return cache;
  }

  function listPrompts() {
    return loadPromptHistory();
  }

  function recordPrompt(text: string | undefined) {
    const entries = loadPromptHistory();
    if (!enabled) return entries;
    const next = addPrompt(entries, text);
    if (next === entries) return entries;
    cache = next;
    save();
    return cache;
  }

  function setPromptLiked(text: string, liked: boolean) {
    const key = promptKey(text);
    const entries = loadPromptHistory();
    const found = entries.find((entry) => promptKey(entry.text) === key);
    // Liking something not in the list yet (a prompt typed but never run) keeps it too.
    if (!found && !liked) return entries;
    const clean = cleanText(text);
    if (!found && !promptKey(clean)) return entries;
    cache = capEntries(
      found
        ? entries.map((entry) => {
            if (entry !== found) return entry;
            const { liked: _liked, ...rest } = entry;
            return liked ? { ...rest, liked: true } : rest;
          })
        : [{ text: clean, at: new Date().toISOString(), uses: 0, liked: true }, ...entries],
    );
    save();
    return cache;
  }

  /** Forgets these prompts. `keep` (keys) spares any that should stay, liked or not. */
  function forgetPrompts(texts: string[], keep = new Set<string>()) {
    const keys = new Set(texts.map(promptKey).filter((key) => key && !keep.has(key)));
    if (!keys.size) return loadPromptHistory();
    const entries = loadPromptHistory();
    const next = entries.filter((entry) => !keys.has(promptKey(entry.text)));
    if (next.length === entries.length) return entries;
    cache = next;
    save();
    return cache;
  }

  function clearPromptHistory({ keepLiked = true } = {}) {
    cache = keepLiked ? loadPromptHistory().filter((entry) => entry.liked) : [];
    save();
    return cache;
  }

  /** For tests: forget what was read, so the next call reads the document again. */
  function resetPromptHistoryCache() {
    cache = null;
  }
  return {
    clearPromptHistory,
    forgetPrompts,
    listPrompts,
    promptHistoryEnabled,
    recordPrompt,
    resetPromptHistoryCache,
    setPromptHistoryEnabled,
    setPromptLiked,
  };
}

const historySets = new Map<string, Record<HistoryKind, ReturnType<typeof createHistory>>>();
function historiesFor(ownerId = "") {
  const key = String(ownerId || "");
  const existing = historySets.get(key);
  if (existing) return existing;
  const seeds = key ? () => [] : () => galleryItems();
  const positive = createHistory(
    "prompt",
    ownerDocumentName("prompt-history", key),
    () => true,
    seeds,
  );
  const histories = {
    positive,
    negative: createHistory(
      "negative",
      ownerDocumentName("negative-prompt-history", key),
      positive.promptHistoryEnabled,
      seeds,
    ),
  };
  historySets.set(key, histories);
  return histories;
}
const historyFor = (kind: HistoryKind, ownerId: string) =>
  historiesFor(ownerId)[kind === "negative" ? "negative" : "positive"];

export const listPrompts = (kind: HistoryKind = "positive", ownerId = "") =>
  historyFor(kind, ownerId).listPrompts();
export const promptHistoryEnabled = (kind: HistoryKind = "positive", ownerId = "") =>
  historyFor(kind, ownerId).promptHistoryEnabled();
export const recordPrompt = (
  text: string | undefined,
  kind: HistoryKind = "positive",
  ownerId = "",
) => historyFor(kind, ownerId).recordPrompt(text);
export function recordGenerationPrompts({
  prompt,
  negative,
  ownerId,
}: {
  prompt?: string;
  negative?: string;
  ownerId?: string;
}) {
  try {
    recordPrompt(prompt, "positive", ownerId);
    if (negative) recordPrompt(negative, "negative", ownerId);
  } catch {
    /* a run matters more than its history */
  }
}
export const setPromptLiked = (
  text: string,
  liked: boolean,
  kind: HistoryKind = "positive",
  ownerId = "",
) => historyFor(kind, ownerId).setPromptLiked(text, liked);
export const forgetPrompts = (
  texts: string[],
  keep = new Set<string>(),
  kind: HistoryKind = "positive",
  ownerId = "",
) => historyFor(kind, ownerId).forgetPrompts(texts, keep);
export const clearPromptHistory = (
  options: { keepLiked?: boolean } = {},
  kind: HistoryKind = "positive",
  ownerId = "",
) => historyFor(kind, ownerId).clearPromptHistory(options);
export const setPromptHistoryEnabled = (on: boolean, ownerId = "") => {
  const histories = historiesFor(ownerId);
  histories.negative.setPromptHistoryEnabled(on);
  return histories.positive.setPromptHistoryEnabled(on);
};
export const resetPromptHistoryCache = () => {
  for (const histories of historySets.values())
    Object.values(histories).forEach((history) => history.resetPromptHistoryCache());
};
