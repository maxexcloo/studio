import { galleryItems } from "./gallery/store.js";
import { dataDir } from "./persistence/data-dir.ts";
import {
  ownerDocumentName,
  readRuntimeDocument,
  writeRuntimeDocument,
} from "./persistence/runtime.ts";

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

/** Two prompts are the same when they only differ in spacing or case. */
export function promptKey(text = "") {
  return String(text || "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function cleanText(text = "") {
  return String(text || "")
    .trim()
    .slice(0, maxPromptLength);
}

function cleanEntries(value) {
  const list = Array.isArray(value?.entries) ? value.entries : Array.isArray(value) ? value : [];
  const seen = new Set();
  const entries = [];
  for (const raw of list) {
    const text = cleanText(raw?.text);
    const key = promptKey(text);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    entries.push({
      text,
      at: Number.isFinite(Date.parse(raw?.at || ""))
        ? new Date(raw.at).toISOString()
        : new Date(0).toISOString(),
      uses: Math.max(0, Math.floor(Number(raw?.uses) || 0)),
      // Stored as `pinned`, which predates Like.
      ...(raw?.pinned ? { liked: true } : {}),
    });
  }
  return capEntries(entries);
}

/** Newest first; at most `historyLimit` unliked and `likedLimit` liked. */
function capEntries(entries) {
  const sorted = [...entries].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  let liked = 0;
  let recent = 0;
  return sorted.filter((entry) =>
    entry.liked ? (liked += 1) <= likedLimit : (recent += 1) <= historyLimit,
  );
}

/** The list with `text` used once more at `at`. */
export function addPrompt(entries, text, at = new Date()) {
  const clean = cleanText(text);
  const key = promptKey(clean);
  if (!key) return entries;
  const previous = entries.find((entry) => promptKey(entry.text) === key);
  const next = {
    text: clean,
    at: new Date(at).toISOString(),
    uses: (previous?.uses || 0) + 1,
    ...(previous?.liked ? { liked: true } : {}),
  };
  return capEntries([next, ...entries.filter((entry) => entry !== previous)]);
}

function createHistory(
  field,
  documentName,
  initiallyEnabled = () => true,
  initialSeedItems = () => galleryItems(),
) {
  let cache = null;
  let enabled = true;

  /**
   * The saved list. The very first time there is none, it starts from the
   * prompts already in the gallery, so the list is useful from day one.
   */
  function loadPromptHistory(seedItems) {
    if (cache) return cache;
    const saved = readRuntimeDocument(dataDir, documentName);
    if (saved) {
      enabled = saved.enabled !== false;
      cache = cleanEntries(saved);
    } else {
      enabled = initiallyEnabled();
      let entries = [];
      const seeds = (enabled ? (seedItems ?? initialSeedItems()) : [])
        .filter((item) => item?.[field] && item.status === "done")
        .sort((a, b) => Date.parse(a.createdAt || 0) - Date.parse(b.createdAt || 0));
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
  function setPromptHistoryEnabled(on) {
    loadPromptHistory();
    enabled = Boolean(on);
    if (!enabled) cache = cache.filter((entry) => entry.liked);
    save();
    return cache;
  }

  function listPrompts() {
    return loadPromptHistory();
  }

  function recordPrompt(text) {
    if (!promptHistoryEnabled()) return cache;
    const entries = addPrompt(loadPromptHistory(), text);
    if (entries === cache) return cache;
    cache = entries;
    save();
    return cache;
  }

  function setPromptLiked(text, liked) {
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
  function forgetPrompts(texts, keep = new Set()) {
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
    loadPromptHistory,
    promptHistoryEnabled,
    recordPrompt,
    resetPromptHistoryCache,
    setPromptHistoryEnabled,
    setPromptLiked,
  };
}

const historySets = new Map();
function historiesFor(ownerId = "") {
  const key = String(ownerId || "");
  if (!historySets.has(key)) {
    const histories = {};
    const seeds = key ? () => [] : () => galleryItems();
    histories.negative = createHistory(
      "negative",
      ownerDocumentName("negative-prompt-history", key),
      () => histories.positive.promptHistoryEnabled(),
      seeds,
    );
    histories.positive = createHistory(
      "prompt",
      ownerDocumentName("prompt-history", key),
      () => true,
      seeds,
    );
    historySets.set(key, histories);
  }
  return historySets.get(key);
}
const historyFor = (kind, ownerId) =>
  historiesFor(ownerId)[kind === "negative" ? "negative" : "positive"];

export const listPrompts = (kind = "positive", ownerId = "") =>
  historyFor(kind, ownerId).listPrompts();
export const promptHistoryEnabled = (kind = "positive", ownerId = "") =>
  historyFor(kind, ownerId).promptHistoryEnabled();
export const recordPrompt = (text, kind = "positive", ownerId = "") =>
  historyFor(kind, ownerId).recordPrompt(text);
export function recordGenerationPrompts({ prompt, negative, ownerId }) {
  try {
    recordPrompt(prompt, "positive", ownerId);
    if (negative) recordPrompt(negative, "negative", ownerId);
  } catch {
    /* a run matters more than its history */
  }
}
export const setPromptLiked = (text, liked, kind = "positive", ownerId = "") =>
  historyFor(kind, ownerId).setPromptLiked(text, liked);
export const forgetPrompts = (texts, keep = new Set(), kind = "positive", ownerId = "") =>
  historyFor(kind, ownerId).forgetPrompts(texts, keep);
export const clearPromptHistory = (options = {}, kind = "positive", ownerId = "") =>
  historyFor(kind, ownerId).clearPromptHistory(options);
export const setPromptHistoryEnabled = (on, ownerId = "") => {
  const histories = historiesFor(ownerId);
  histories.negative.setPromptHistoryEnabled(on);
  return histories.positive.setPromptHistoryEnabled(on);
};
export const resetPromptHistoryCache = () => {
  for (const histories of historySets.values())
    Object.values(histories).forEach((history) => history.resetPromptHistoryCache());
};
