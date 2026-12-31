import { count } from "../../lib/values/format";
// What a card made of a tool's answer holds, and the words a reader of one is put together from.
import { isRecord } from "../../lib/values/is-record";

export type ToolResolvers = {
  model: (id: string) => string;
  lora: (id: string) => string;
};

export type ToolRow = {
  title: string;
  badges?: string[];
  detail?: string;
};

export type ToolInfo = {
  /** Short scope or query shown beside the tool title even while folded. */
  context?: string;
  /** Short count or outcome shown at the right of the header even while folded. */
  badge?: string;
  /** Structured entries shown when unfolded (models, LoRAs, projects, posts, etc.). */
  rows?: ToolRow[];
  /** Named summary lines shown when unfolded. */
  lines?: [string, string][];
  /** Plain text for Copy. */
  copyText?: string;
};

export const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : "");
export const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
export const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
export const strings = (v: unknown) => list(v).map(str).filter(Boolean);

export const clip = (text: string, max = 160) =>
  text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;

const KIND_LABEL: Record<string, string> = {
  image: "Image",
  video: "Video",
  audio: "Audio",
  chat: "Text",
  edit: "Edit",
};

export const kindLabel = (k: string) => KIND_LABEL[k] ?? toolTitle(k);

const STATUS_LABEL: Record<string, string> = {
  cancelled: "Stopped",
  cancelling: "Stopping",
  queued: "Waiting",
};

/** A job's or record's status in Studio's words. */
export const statusLabel = (status: string) => STATUS_LABEL[status] ?? toolTitle(status);

export const itemLabel = (v: unknown): string => {
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (!isRecord(v)) return "";
  for (const key of [
    "name",
    "title",
    "label",
    "repo",
    "username",
    "email",
    "path",
    "id",
    "model",
  ]) {
    const val = str(v[key]);
    if (val) return val;
  }
  return "";
};

const copyOf = (rows?: ToolRow[], lines?: [string, string][]) => {
  const parts: string[] = [];
  if (lines?.length) parts.push(...lines.map(([k, v]) => `${k}: ${v}`));
  if (rows?.length) {
    parts.push(
      ...rows.map((r) =>
        [r.title, r.badges?.length ? `(${r.badges.join(", ")})` : "", r.detail]
          .filter(Boolean)
          .join(" — "),
      ),
    );
  }
  return parts.join("\n");
};

export const finish = (info: Omit<ToolInfo, "copyText">): ToolInfo => {
  const rows = info.rows?.length ? info.rows : undefined;
  const filtered = info.lines?.filter(([, v]) => v);
  const lines = filtered?.length ? filtered : undefined;
  return { ...info, rows, lines, copyText: copyOf(rows, lines) || undefined };
};

function formatValue(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "number" || typeof v === "string") return clip(String(v), 240);
  if (Array.isArray(v)) {
    if (!v.length) return "None";
    const labels = v.map(itemLabel).filter(Boolean);
    if (labels.length === v.length) {
      return labels.slice(0, 8).join(", ") + (v.length > 8 ? ` and ${v.length - 8} More` : "");
    }
    return count(v.length, "Item");
  }
  if (isRecord(v)) {
    const label = itemLabel(v);
    if (label) return label;
    return Object.entries(v)
      .filter(([, child]) => child !== null && child !== undefined && child !== "")
      .slice(0, 4)
      .map(([k, child]) => `${toolTitle(k)}: ${formatValue(child)}`)
      .join(" · ");
  }
  return String(v);
}

export function genericLines(value: unknown): [string, string][] {
  if (Array.isArray(value)) return value.length ? [["Items", formatValue(value)]] : [];
  if (!isRecord(value)) return value == null ? [] : [["Result", String(value)]];
  return Object.entries(value)
    .filter(([key, v]) => key !== "note" && key !== "person" && v != null && v !== "")
    .map(([key, v]): [string, string] => [toolTitle(key), formatValue(v)])
    .filter(([, text]) => text);
}

/**
 * A tool's name as people read it: `edit_library` is Edit Library, and an outside server's
 * `home_assistant__turn_on` is Home Assistant · Turn On.
 */
export const toolTitle = (name: string) =>
  name
    .split("__")
    .map((part) =>
      part
        .split("_")
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join(" "),
    )
    .join(" · ");

/** The most records one call opens; more are the model's to name. */
export const MOST = 6;
/** The records an answer lists, or the one it is, as links open them; `keeps` leaves out the rest. */
export const records = (
  list: unknown,
  one: Record<string, unknown>,
  keeps: (r: { name?: string }) => boolean = () => true,
) =>
  (Array.isArray(list) ? list : [one])
    .filter(
      (r): r is { id: number; name?: string; title?: string } =>
        isRecord(r) && typeof r.id === "number",
    )
    .filter(keeps)
    .slice(0, MOST);
