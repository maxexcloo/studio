/**
 * The assistant's fixed options, edited in Library › Templates: `<data>/prompt-styles.json`
 * holds `{styles, meta}`, each style `{id, kind, label, description,
 * instruction, enabled, uncensored?}`. An `uncensored` style is offered only to accounts with
 * Uncensored Models, which also see every other style. `kind` is the menu it belongs to: `improve` (Improve
 * Prompt's rewrite styles), `animate` (Animate's themes) or `change` (fixed AI edits); IDs are
 * unique within a kind. A data folder without the file has the built-in seed
 * (assistant-presets.ts); the first save records it as version 1. Every save is a new version under
 * `<data>/history/prompt-styles/<n>.json`, refused when stale (`baseHash`); a chat draft is
 * AI-Drafted until an administrator approves it, as for guides (profile/store.ts). Custom… and
 * Improve Prompt's Follow Guide are built in system options and never stored.
 */
import path from "node:path";

import {
  type ImageChangeAction,
  type PromptStyle,
  imageChangeActions,
  maxMenuBrief,
} from "../../shared/suggestions.ts";
import { failure } from "../domain/direct-route.ts";
import { isObject } from "../domain/values.ts";
import { currentDataDir } from "../persistence/data-dir.ts";
import { readJsonFile, writeJsonFile } from "../persistence/json-store.ts";
import { hashOf, versionsIn, writeVersion } from "../profile/store.ts";
import {
  type MenuStyle,
  customStyles,
  defaultPreset,
  seedStyles,
  systemStyles,
} from "./assistant-presets.ts";

const origins = ["seed", "studio", "ai", "chat"] as const;
type Origin = (typeof origins)[number];
const styleKinds: PromptStyle["kind"][] = ["improve", "animate", "change"];
const text = (value: unknown, max: number) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

type StyleVersion = {
  version: number;
  origin: Origin;
  aiDrafted: boolean;
  by: string;
};
type StoredStyles = {
  styles: PromptStyle[];
  meta?: StyleVersion & { editedAt: string; approvedAt?: string; approvedBy?: string };
};
type VersionEntry = StyleVersion & {
  styles: PromptStyle[];
  at: string;
  hash: string;
  note?: string;
};
type DraftOptions = { by?: string; baseHash?: string };
type SaveOptions = DraftOptions & { origin?: Origin; aiDrafted?: boolean };

/** The IDs built in per kind, which a stored style must not take. */
const systemIds = new Set([
  ...Object.values(systemStyles).flatMap((styles) => styles.map((style) => style.id)),
  ...Object.values(customStyles).map((style) => style.id),
]);
const editableStyles = (styles: readonly PromptStyle[]) =>
  styles.filter((entry) => !systemStyles[entry.kind]?.some((style) => style.id === entry.id));

function cleanStyles(value: unknown): PromptStyle[] {
  if (!Array.isArray(value)) throw failure("Prompt styles are a list.");
  const seen = new Set<string>();
  return value.map((entry, index) => {
    if (!isObject(entry)) throw failure(`Style ${index + 1} is not an object.`);
    const id = text(entry.id, 40);
    const kind = styleKinds.find((name) => name === entry.kind);
    if (!kind) throw failure(`Style ${index + 1} needs a kind.`);
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id) || systemIds.has(id) || seen.has(`${kind}:${id}`))
      throw failure(`Style ${index + 1} needs its own lowercase ID.`);
    seen.add(`${kind}:${id}`);
    let actions: ImageChangeAction[] | undefined;
    if (kind === "change" && entry.actions !== undefined) {
      const selected = entry.actions;
      if (
        !Array.isArray(selected) ||
        !selected.length ||
        selected.some((action) => !imageChangeActions.includes(action))
      )
        throw failure(`Style ${index + 1} needs Edit or Recreate as its action.`);
      actions = [...new Set<ImageChangeAction>(selected)];
    }
    const style = {
      id,
      kind,
      label: text(entry.label, 40),
      description: text(entry.description, maxMenuBrief),
      instruction: text(entry.instruction, 2000),
      enabled: entry.enabled !== false,
      ...(kind === "animate" && entry.modifier === true ? { modifier: true } : {}),
      ...(actions && { actions }),
      ...(entry.uncensored === true ? { uncensored: true } : {}),
    };
    if (!style.label || !style.description || !style.instruction)
      throw failure(`Style ${index + 1} needs a name, a brief and an instruction.`);
    return style;
  });
}

export function createPromptStyleStore({ dataDir = currentDataDir() } = {}) {
  const file = path.join(dataDir, "prompt-styles.json");
  const historyDir = path.join(dataDir, "history", "prompt-styles");
  const read = (): StoredStyles | null => {
    try {
      const value = readJsonFile(file);
      return isObject(value) && Array.isArray(value.styles) ? (value as StoredStyles) : null;
    } catch {
      return null;
    }
  };

  /** Every style in order, with the list's hash (an edit's base) and meta. */
  function list() {
    const stored = read();
    const styles = stored ? stored.styles : structuredClone(seedStyles);
    return { styles: editableStyles(styles), hash: hashOf(styles), meta: stored?.meta ?? null };
  }

  function addVersion(
    styles: PromptStyle[],
    {
      by,
      origin,
      aiDrafted = false,
      note = "",
    }: { by: string; origin: Origin; aiDrafted?: boolean; note?: string },
  ) {
    const version = (versionsIn(historyDir).at(-1) || 0) + 1;
    const at = new Date().toISOString();
    const entry = {
      version,
      at,
      by: String(by || origin),
      origin,
      aiDrafted: Boolean(aiDrafted),
      hash: hashOf(styles),
      ...(note ? { note } : {}),
    };
    writeVersion(historyDir, version, { ...entry, styles });
    return { version, origin, aiDrafted: entry.aiDrafted, editedAt: at, by: entry.by };
  }

  /** Saves the whole list as a new version; unchanged is a no-op. */
  function save(
    value: unknown,
    { by = "", origin = "studio", aiDrafted = false, baseHash = "" }: SaveOptions = {},
  ) {
    if (!origins.includes(origin)) throw failure("Choose who made the change.");
    const current = list();
    if (baseHash && baseHash !== current.hash)
      throw failure(
        "The prompt styles changed since you opened them. Reload them, then make your edit again.",
        409,
      );
    const styles = cleanStyles(value);
    if (hashOf(styles) === current.hash && Boolean(current.meta?.aiDrafted) === Boolean(aiDrafted))
      return current;
    if (!versionsIn(historyDir).length)
      addVersion(current.styles, { by: "seed", origin: "seed", note: "Before the first edit" });
    const meta = addVersion(styles, { by, origin, aiDrafted });
    writeJsonFile(file, { styles, meta });
    return list();
  }

  function versions() {
    return versionsIn(historyDir)
      .reverse()
      .map((n) => {
        const { styles: _styles, ...rest } = version(n);
        return rest;
      });
  }

  function version(n: string | number) {
    if (!versionsIn(historyDir).includes(Number(n)))
      throw failure("That prompt styles version was not found.", 404);
    return readJsonFile(path.join(historyDir, `${Number(n)}.json`)) as VersionEntry;
  }

  /** Restores an earlier version as a new version (history only grows). */
  const revert = (n: string | number, options?: SaveOptions) =>
    save(editableStyles(version(n).styles), options);

  /** Clears AI-Drafted (an administrator reviewed the list). */
  function approve({ by = "", baseHash = "" }: DraftOptions = {}) {
    if (baseHash && baseHash !== list().hash)
      throw failure("The templates changed since you opened them. Reload before approving.", 409);
    const stored = read();
    if (!stored?.meta?.aiDrafted) return list();
    stored.meta = {
      ...stored.meta,
      aiDrafted: false,
      approvedAt: new Date().toISOString(),
      approvedBy: String(by || ""),
    };
    writeJsonFile(file, stored);
    return list();
  }

  /** A kind's enabled styles alphabetically, then its system styles, then Custom; not its modifiers. */
  function usable(kind: PromptStyle["kind"]): MenuStyle[] {
    const custom = customStyles[kind];
    return [
      ...list()
        .styles.filter((style) => style.kind === kind && style.enabled && !style.modifier)
        .sort((a, b) =>
          a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: "base" }),
        ),
      ...(systemStyles[kind] || []),
      ...(custom ? [custom] : []),
    ];
  }

  /** An enabled Animate modifier, by id; null otherwise. */
  const modifier = (id: unknown) =>
    list().styles.find(
      (entry) => entry.kind === "animate" && entry.id === id && entry.enabled && entry.modifier,
    ) || null;

  /** An enabled style, modifier, system style or Custom of a kind by id; null otherwise. */
  const style = (kind: PromptStyle["kind"], id: unknown): MenuStyle | null =>
    usable(kind).find((entry) => entry.id === id) || (kind === "animate" ? modifier(id) : null);

  /** A kind's enabled modifiers alphabetically. */
  const modifiers = () =>
    list()
      .styles.filter((style) => style.kind === "animate" && style.enabled && style.modifier)
      .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));

  /** The style a rewrite uses when none is asked for: Enhance where eligible, else the first. */
  const defaultId = (uncensored = false, presets = usable("improve")) => {
    const eligible = presets.filter((entry) => uncensored || !entry.uncensored);
    return (eligible.find((entry) => entry.id === defaultPreset) || eligible[0]).id;
  };

  return {
    file,
    list,
    save,
    versions,
    version,
    revert,
    approve,
    usable,
    modifiers,
    modifier,
    style,
    defaultId,
  };
}

/** A selected change template that the caller's account may use. */
export function changeTemplate(id: unknown, uncensored: boolean) {
  const template = promptStyleStore().style("change", id);
  return template && !template.custom && (uncensored || !template.uncensored) ? template : null;
}

const stores = new Map<string, ReturnType<typeof createPromptStyleStore>>();
/** The shared store for a data folder: one writer per file. */
export function promptStyleStore(options: { dataDir?: string } = {}) {
  const key = options.dataDir || currentDataDir();
  const existing = stores.get(key);
  if (existing) return existing;
  const store = createPromptStyleStore({ ...options, dataDir: key });
  stores.set(key, store);
  return store;
}
