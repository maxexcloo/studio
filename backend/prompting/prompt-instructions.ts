import path from "node:path";

import { promptVariable, promptVariables } from "../../shared/prompt-variables.ts";
import { failure } from "../domain/direct-route.ts";
import { currentDataDir } from "../persistence/data-dir.ts";
import { readJsonFile, writeJsonFile } from "../persistence/json-store.ts";
import { conflict, hashOf, versionsIn, writeVersion } from "../profile/store.ts";
import {
  type PromptInstructionSeed,
  promptInstructionDefaults,
} from "./prompt-instruction-defaults.ts";
import { promptInstructionUsedBy } from "./prompt-instruction-used-by.ts";

const maxInstructionLength = 24_000;

type InstructionId = keyof typeof promptInstructionDefaults;
type InstructionText = { text: string; version: number };
type SavedInstruction = InstructionText & { at?: string; by?: string };
type InstructionSnapshot = {
  at: string;
  instructions: Partial<Record<InstructionId, InstructionText>>;
};
type InstructionRecord = Readonly<
  PromptInstructionSeed & {
    id: InstructionId;
    initial: string;
    hash: string;
    usedBy: string;
    version: number | null;
    isDefault: boolean;
    editedAt?: string;
  }
>;

export function createPromptInstructionStore({ dataDir = currentDataDir() } = {}) {
  const root = path.join(dataDir, "history", "prompt-instructions");
  const dir = (id: string) => path.join(root, id);
  const defaultsFile = path.join(root, "defaults.json");
  let defaults: InstructionSnapshot | undefined;
  try {
    defaults = readJsonFile(defaultsFile) as InstructionSnapshot;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const current = new Map<string, InstructionRecord>();
  function instructionId(id: string): InstructionId {
    if (!Object.hasOwn(promptInstructionDefaults, id))
      throw failure("That prompt instruction was not found.", 404);
    return id as InstructionId;
  }
  const version = (id: string, number: number) =>
    readJsonFile(path.join(dir(id), `${number}.json`)) as SavedInstruction;
  function get(id: string) {
    const cached = current.get(id);
    if (cached) return cached;
    const key = instructionId(id);
    const { text: bundled, ...details } = promptInstructionDefaults[key];
    const baseline = defaults?.instructions[key];
    const persistedDefault = baseline?.text ?? bundled;
    // A reset must use the current placeholders even when the live text predates them.
    const initial =
      JSON.stringify(promptVariables(persistedDefault)) === JSON.stringify(promptVariables(bundled))
        ? persistedDefault
        : bundled;
    const number = versionsIn(dir(id)).at(-1);
    const saved = number && (!baseline || number > baseline.version) ? version(id, number) : null;
    const text = saved?.text ?? persistedDefault;
    const editedAt = saved?.at ?? (baseline && defaults?.at);
    const record: InstructionRecord = Object.freeze({
      id: key,
      ...details,
      usedBy: promptInstructionUsedBy[key],
      text,
      initial,
      hash: hashOf({ text, initial, number }),
      version: number ?? null,
      isDefault: text === initial,
      ...(editedAt ? { editedAt } : {}),
    });
    current.set(id, record);
    return record;
  }
  function save(
    id: string,
    text: unknown,
    { by = "", baseHash }: { by?: string; baseHash?: string } = {},
  ) {
    const saved = get(id);
    if (baseHash !== saved.hash)
      throw conflict(
        "The prompt changed since you opened it. Reload it, then make your edit again.",
      );
    if (typeof text !== "string" || !text.trim() || text.length > maxInstructionLength)
      throw failure(`Enter prompt text of up to ${maxInstructionLength} characters.`);
    const required = promptVariables(saved.initial);
    if (JSON.stringify(promptVariables(text)) !== JSON.stringify(required))
      throw failure(
        `Keep the placeholders from the default prompt: ${required.map((name) => `{{${name}}}`).join(", ") || "(none)"}.`,
      );
    if (text === saved.text) return saved;
    const number = (saved.version || 0) + 1;
    writeVersion(dir(id), number, {
      version: number,
      text,
      by,
      at: new Date().toISOString(),
    });
    current.delete(id);
    return get(id);
  }
  return {
    list: () => Object.keys(promptInstructionDefaults).map(get),
    adoptDefaults() {
      const listed = Object.keys(promptInstructionDefaults).map(get);
      const snapshot = defaults;
      if (snapshot && listed.every(({ id, isDefault }) => isDefault && snapshot.instructions[id]))
        return { at: snapshot.at, count: listed.length };
      // The snapshot resets every instruction in one write without deleting its existing versions.
      const next = {
        at: new Date().toISOString(),
        instructions: Object.fromEntries(
          listed.map(({ id, text, version }) => [id, { text, version: version ?? 0 }]),
        ),
      };
      writeJsonFile(defaultsFile, next);
      defaults = next;
      current.clear();
      return { at: next.at, count: listed.length };
    },
    get,
    save,
    history(id: string) {
      instructionId(id);
      return versionsIn(dir(id))
        .reverse()
        .map((number) => version(id, number));
    },
  };
}

const stores = new Map<string, ReturnType<typeof createPromptInstructionStore>>();
export function promptInstructionStore() {
  const dataDir = currentDataDir();
  const existing = stores.get(dataDir);
  if (existing) return existing;
  const store = createPromptInstructionStore({ dataDir });
  stores.set(dataDir, store);
  return store;
}

/** Replace placeholders once, so literal placeholder text in request data is preserved. */
export function promptInstruction(id: string, values: Record<string, unknown> = {}) {
  const { text } = promptInstructionStore().get(id);
  return text
    .split("\n")
    .flatMap((line) => {
      const expanded = line.replace(promptVariable, (_match, name: string) => {
        const value = Object.hasOwn(values, name) ? values[name] : undefined;
        return value == null || value === false ? "" : String(value);
      });
      return expanded || !line ? [expanded] : [];
    })
    .join("\n");
}
