import { count } from "../../lib/format";
import { toolTitle } from "./tools";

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

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === "object" && !Array.isArray(v);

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

export const formatStrength = (strength: unknown, range: unknown) => {
  const s = num(strength);
  const r = list(range).filter((x): x is number => typeof x === "number");
  if (s !== undefined && r.length === 2) return `${s} (${r[0]}–${r[1]})`;
  if (s !== undefined) return `Strength ${s}`;
  if (r.length === 2) return `${r[0]}–${r[1]}`;
  return "";
};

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

function formatTasteSide(side: unknown, resolve: ToolResolvers): { text: string; count: number } {
  if (!isRecord(side)) return { text: "", count: 0 };
  const refs = list(side.refs)
    .filter(isRecord)
    .map((r) => {
      const kind = str(r.kind);
      const id = str(r.id);
      const label =
        kind === "models" ? resolve.model(id) : kind === "loras" ? resolve.lora(id) : id;
      const mark = r.always ? " (Always)" : r.never ? " (Never)" : "";
      return label ? `${label}${mark}` : "";
    })
    .filter(Boolean);
  const note = str(side.text);
  const parts = [...refs, ...(note ? [note] : [])];
  return { text: parts.join(", "), count: refs.length + (note ? 1 : 0) };
}

export function tasteInfo(
  name: string,
  args: Record<string, unknown>,
  value: unknown,
  resolve: ToolResolvers,
) {
  if (name === "rate_lora") {
    const lora = str(args.name);
    const rating = str(args.rating);
    return finish({
      context: lora ? resolve.lora(lora) : undefined,
      badge: rating === "none" ? "Cleared" : rating ? toolTitle(rating) : "Updated",
    });
  }
  if (!isRecord(value)) return undefined;
  const prefs = isRecord(value.preferences) ? value.preferences : {};
  const likes = formatTasteSide(prefs.likes, resolve);
  const dislikes = formatTasteSide(prefs.dislikes, resolve);
  const areas = strings(prefs.areas).map(toolTitle);
  const notes = list(value.notes)
    .map((n) => (isRecord(n) ? str(n.text) || str(n.note) : str(n)))
    .filter(Boolean);
  const asks = list(value.asks)
    .map((a) => (isRecord(a) ? str(a.phrase) || str(a.text) : str(a)))
    .filter(Boolean);
  const suggestions = list(value.suggestions)
    .map((s) => (isRecord(s) ? str(s.title) : ""))
    .filter(Boolean);
  const cast = strings(prefs.cast);
  const badgeParts = [
    likes.count ? count(likes.count, "Like") : "",
    dislikes.count ? count(dislikes.count, "Avoid") : "",
    suggestions.length ? count(suggestions.length, "Suggestion") : "",
  ].filter(Boolean);
  return finish({
    badge:
      name === "edit_taste"
        ? "Saved"
        : badgeParts.join(" · ") || (notes.length ? count(notes.length, "Note") : "Empty"),
    lines: [
      ["Likes", likes.text],
      ["Avoids", dislikes.text],
      ["Applies To", areas.join(", ")],
      ["Cast", cast.slice(0, 6).join("; ")],
      ["Notes", notes.slice(0, 6).join(" · ")],
      ["Learnt", asks.slice(0, 6).join(", ")],
      ["Suggestions", suggestions.slice(0, 6).join(" · ")],
    ],
  });
}

export function dreamInfo(
  name: string,
  args: Record<string, unknown>,
  value: unknown,
  resolve: ToolResolvers,
) {
  const action = str(args.action);
  if (!isRecord(value)) return undefined;
  if (name === "judge_dream") {
    return finish({
      context: action ? toolTitle(action) : undefined,
      badge:
        action === "pause"
          ? "Paused"
          : action === "resume"
            ? "Running"
            : action === "settings"
              ? "Saved"
              : "Done",
      lines: genericLines(value),
    });
  }
  if (action === "status") {
    const img = isRecord(value.image) ? value.image : {};
    const vid = isRecord(value.video) ? value.video : {};
    const ready = (num(img.ready) ?? 0) + (num(vid.ready) ?? 0);
    const paused = value.paused === true || value.running === false;
    const fmt = (k: Record<string, unknown>) => {
      const r = num(k.ready);
      const t = num(k.today);
      const lim = num(k.limit);
      return [
        r !== undefined ? `${r} Ready` : "",
        t !== undefined ? (lim !== undefined ? `${t} of ${lim} Today` : `${t} Today`) : "",
      ]
        .filter(Boolean)
        .join(" · ");
    };
    const inbox = num(value.inbox) ?? list(value.proposals).length;
    return finish({
      context: "Status",
      badge: paused ? "Paused" : `${ready} Ready`,
      lines: [
        ["State", paused ? "Paused" : "Running"],
        ["Images", fmt(img)],
        ["Videos", fmt(vid)],
        ["Inbox", inbox ? count(inbox, "Suggestion") : ""],
      ],
    });
  }
  if (Array.isArray(value.cards)) {
    const cards = value.cards.filter(isRecord);
    const ctx = [
      str(args.kind) && kindLabel(str(args.kind)),
      str(args.source) && toolTitle(str(args.source)),
      str(args.model) && resolve.model(str(args.model)),
    ]
      .filter(Boolean)
      .join(" · ");
    return finish({
      context: ctx || "Deck",
      badge: cards.length ? count(cards.length, "Card") : "Empty Deck",
      rows: cards.map((c) => {
        const prompt = str(c.prompt) || str(c.subject) || `Card #${c.id ?? ""}`;
        const models = list(c.jobs)
          .filter(isRecord)
          .map((j) => str(j.modelName) || resolve.model(str(j.model)));
        return {
          title: clip(prompt, 100),
          badges: [
            str(c.kind) && kindLabel(str(c.kind)),
            ...new Set(models),
            str(c.source) && toolTitle(str(c.source)),
          ].filter(Boolean),
        };
      }),
    });
  }
  const proposals = list(value.proposals ?? value.items).filter(isRecord);
  if (action === "inbox" || Array.isArray(value.proposals)) {
    return finish({
      context: "Inbox",
      badge: proposals.length ? count(proposals.length, "Suggestion") : "Empty",
      rows: proposals.map((p) => ({
        title: str(p.title) || toolTitle(str(p.kind)),
        badges: [str(p.kind) && toolTitle(str(p.kind))].filter(Boolean),
        detail: str(p.why) ? clip(str(p.why)) : undefined,
      })),
    });
  }
  if (action === "discards" && Array.isArray(value.results)) {
    const items = value.results.filter(isRecord);
    return finish({
      context: "Discards",
      badge: items.length
        ? `${items.length}${value.nextCursor ? "+" : ""} ${items.length === 1 ? "Discard" : "Discards"}`
        : "None",
      rows: items.map((d) => ({
        title: clip(str(d.prompt) || kindLabel(str(d.kind)), 100),
        badges: [
          str(d.kind) && kindLabel(str(d.kind)),
          str(d.reason) && toolTitle(str(d.reason)),
        ].filter(Boolean),
      })),
    });
  }
  return undefined;
}

/** Chat presets as a call listed or changed them, the account's own before everyone's. */
export function presetsInfo(value: unknown, resolve: ToolResolvers) {
  if (!isRecord(value)) return undefined;
  if (str(value.deleted)) return finish({ context: str(value.deleted), badge: "Deleted" });
  const row = (p: Record<string, unknown>, everyone?: boolean): ToolRow => ({
    title: str(p.name),
    badges: [
      str(p.model) && resolve.model(str(p.model)),
      str(p.thinking) && `Thinking ${toolTitle(str(p.thinking))}`,
      everyone ? "Everyone" : "",
    ].filter(Boolean),
    detail: str(p.instructions) ? clip(str(p.instructions)) : undefined,
  });
  if (str(value.name))
    return finish({ context: str(value.name), badge: "Saved", rows: [row(value)] });
  const rows = [
    ...list(value.own)
      .filter(isRecord)
      .map((p) => row(p)),
    ...list(value.everyone)
      .filter(isRecord)
      .map((p) => row(p, true)),
  ];
  return finish({ badge: rows.length ? count(rows.length, "Preset") : "No Presets", rows });
}

export function projectInfo(value: unknown, resolve: ToolResolvers) {
  if (!isRecord(value)) return undefined;
  if (Array.isArray(value.projects)) {
    const projects = value.projects.filter(isRecord);
    return finish({
      badge: projects.length ? count(projects.length, "Project") : "No Projects",
      rows: projects.map((p) => {
        const brief = isRecord(p.brief) ? p.brief : {};
        return {
          title: str(p.name) || `Project #${p.id ?? ""}`,
          badges: [p.enabled === false ? "Paused" : "Active", p.favoured ? "Favoured" : ""].filter(
            Boolean,
          ),
          detail: str(brief.description) ? clip(str(brief.description)) : undefined,
        };
      }),
    });
  }
  if (Array.isArray(value.sources)) {
    const sources = value.sources.filter(isRecord);
    return finish({
      context: "Sources",
      badge: sources.length ? count(sources.length, "Source") : "No Sources",
      rows: sources.map((s) => ({
        title: str(s.title) || str(s.name) || str(s.link) || `Source #${s.id ?? ""}`,
        badges: [
          str(s.kind) && toolTitle(str(s.kind)),
          str(s.site) && toolTitle(str(s.site)),
        ].filter(Boolean),
      })),
    });
  }
  if (str(value.name)) {
    const brief = isRecord(value.brief) ? value.brief : {};
    const limits = isRecord(value.constraints) ? value.constraints : {};
    return finish({
      context: str(value.name),
      badge: value.enabled === false ? "Paused" : "Active",
      lines: [
        ["Name", str(value.name)],
        ["Brief", str(brief.description)],
        ["Styles", str(brief.styles)],
        ["Avoid", str(brief.avoid)],
        ["LoRAs", strings(brief.loras).map(resolve.lora).join(", ")],
        ["Models", strings(limits.models).map(resolve.model).join(", ")],
      ],
    });
  }
  return undefined;
}

export function civitaiInfo(args: Record<string, unknown>, value: unknown) {
  if (!isRecord(value)) return undefined;
  const ctx = [str(args.query), str(args.kind) && toolTitle(str(args.kind)), str(args.base_model)]
    .filter(Boolean)
    .join(" · ");
  if (Array.isArray(value.items)) {
    const items = value.items.filter(isRecord);
    const isModel = items.some((x) => typeof x.type === "string" && typeof x.name === "string");
    return finish({
      context: ctx || undefined,
      badge: items.length ? count(items.length, isModel ? "Model" : "Item") : "None",
      rows: items.map((item) => {
        if (isModel) {
          const versions = list(item.versions).filter(isRecord);
          const base = str(versions[0]?.baseModel);
          return {
            title: str(item.name),
            badges: [str(item.type), str(item.creator), base].filter(Boolean),
            detail: strings(item.tags).slice(0, 6).join(", ") || undefined,
          };
        }
        const fallback = `${toolTitle(str(item.kind) || "Media")} #${item.id ?? ""}`;
        return {
          title: clip(str(item.prompt) || fallback, 100),
          badges: [
            str(item.kind) && toolTitle(str(item.kind)),
            str(item.model),
            str(item.baseModel),
            num(item.likes) ? `${item.likes} Likes` : "",
          ].filter(Boolean),
        };
      }),
    });
  }
  if (str(value.name) && str(value.type)) {
    const versions = list(value.versions).filter(isRecord);
    const words = versions.flatMap((v) => strings(v.trainedWords)).slice(0, 8);
    return finish({
      context: str(value.name),
      badge: [str(value.type), versions.length ? count(versions.length, "Version") : ""]
        .filter(Boolean)
        .join(" · "),
      lines: [
        ["Creator", str(value.creator)],
        ["Base", [...new Set(versions.map((v) => str(v.baseModel)).filter(Boolean))].join(", ")],
        ["Triggers", words.join(", ")],
        ["Tags", strings(value.tags).slice(0, 10).join(", ")],
        ["Description", clip(str(value.description), 240)],
      ],
    });
  }
  return undefined;
}

export function redditInfo(args: Record<string, unknown>, value: unknown) {
  if (!isRecord(value)) return undefined;
  const posts = list(value.posts ?? (Array.isArray(value.items) ? value.items : [])).filter(
    isRecord,
  );
  if (posts.length && posts.some((p) => str(p.title) || str(p.subreddit))) {
    return finish({
      context: str(args.path) || undefined,
      badge: count(posts.length, "Post"),
      rows: posts.map((p) => ({
        title: clip(str(p.title) || `Post ${str(p.id)}`, 110),
        badges: [
          str(p.subreddit) && `r/${str(p.subreddit)}`,
          num(p.score) !== undefined ? `${p.score} pts` : "",
          list(p.media).length ? count(list(p.media).length, "Media", "Media") : "",
        ].filter(Boolean),
        detail: str(p.prompt) ? clip(str(p.prompt), 120) : undefined,
      })),
    });
  }
  if (isRecord(value.post)) {
    const p = value.post;
    const comments = list(value.comments);
    return finish({
      context: str(p.subreddit) ? `r/${str(p.subreddit)}` : undefined,
      badge: comments.length ? count(comments.length, "Comment") : "Post",
      lines: [
        ["Title", str(p.title)],
        ["Author", str(p.author) ? `u/${str(p.author)}` : ""],
        ["Score", num(p.score) !== undefined ? String(p.score) : ""],
        ["Prompt", clip(str(p.prompt), 200)],
        ["Text", clip(str(p.text), 240)],
      ],
    });
  }
  return undefined;
}

export function storyboardInfo(value: unknown) {
  if (!isRecord(value)) return undefined;
  const shots = (n: number) => (n ? count(n, "Shot") : "No Shots");
  if (Array.isArray(value.storyboards)) {
    const all = value.storyboards.filter(isRecord);
    return finish({
      badge: all.length ? count(all.length, "Storyboard") : "No Storyboards",
      rows: all.map((b) => ({
        title: str(b.title) || clip(str(b.brief), 80) || "Untitled Storyboard",
        badges: [shots(num(b.shots) ?? 0)],
      })),
    });
  }
  const rows = list(value.shots).filter(isRecord);
  return finish({
    context: str(value.title) || undefined,
    badge: shots(rows.length),
    rows: rows.map((s) => ({
      title: clip(str(s.prompt), 120),
      badges: [`${num(s.seconds) ?? 0} s`],
      detail: str(s.camera) || undefined,
    })),
  });
}
