import { count } from "../../lib/format";
import { isRecord } from "../../lib/is-record";
import { SPEEDS } from "../../ui/menu-items";
import {
  civitaiInfo,
  clip,
  dreamInfo,
  finish,
  formatStrength,
  genericLines,
  itemLabel,
  kindLabel,
  list,
  num,
  presetsInfo,
  projectInfo,
  redditInfo,
  statusLabel,
  str,
  storyboardInfo,
  strings,
  tasteInfo,
  type ToolInfo,
  type ToolResolvers,
  type ToolRow,
} from "./tool-info-extra";
import { toolLine, toolTitle } from "./tools";

export type { ToolInfo, ToolResolvers, ToolRow };

const parse = (json: string | undefined): unknown => {
  if (!json) return undefined;
  try {
    return JSON.parse(json);
  } catch {
    return undefined;
  }
};

function modelsInfo(args: Record<string, unknown>, value: unknown, resolve: ToolResolvers) {
  const kind = str(args.kind);
  const items = list(value).filter(isRecord);
  const rows: ToolRow[] = items.map((m) => {
    const id = str(m.id);
    const caps = isRecord(m.capabilities) ? m.capabilities : {};
    const mKind = str(caps.kind) || (m.chat ? "chat" : "");
    const tier = str(m.tier);
    const defaults = strings(m.defaultFor);
    const defaultBadge = defaults.length
      ? defaults.length === 1 && defaults[0] === mKind
        ? "Default"
        : `Default: ${defaults.map(kindLabel).join(", ")}`
      : "";
    const badges = [
      !kind && mKind ? kindLabel(mKind) : "",
      tier ? toolTitle(tier) : "",
      defaultBadge,
      m.editsImages ? "Edits" : "",
      caps.loras ? "LoRAs" : "",
      caps.provider === "cloud" || caps.cloud ? "Cloud" : "",
      mKind === "video" && caps.audio ? "Audio" : "",
    ].filter(Boolean);
    const notes = [
      caps.references ? "References" : "",
      caps.videoClips ? "Video Clips" : "",
      list(m.voices).length ? count(list(m.voices).length, "Voice") : "",
    ].filter(Boolean);
    return { title: resolve.model(id) || id, badges, detail: notes.join(" · ") || undefined };
  });
  return finish({
    context: kind ? kindLabel(kind) : undefined,
    badge: items.length ? count(items.length, "Model") : "No Models",
    rows,
  });
}

function lorasInfo(args: Record<string, unknown>, value: unknown, resolve: ToolResolvers) {
  const model = str(args.model);
  if (Array.isArray(value)) {
    const items = value.filter(isRecord);
    const rows: ToolRow[] = items.map((l) => {
      const id = str(l.name) || str(l.id);
      const strength = formatStrength(l.strength, l.strengthRange);
      const badges = [strength, l.editOnly ? "Edit Only" : ""].filter(Boolean);
      return {
        title: resolve.lora(id) || id,
        badges,
        detail: str(l.description) ? clip(str(l.description)) : undefined,
      };
    });
    return finish({
      context: model ? resolve.model(model) : undefined,
      badge: items.length ? count(items.length, "LoRA") : "No LoRAs",
      rows,
    });
  }
  if (!isRecord(value)) return undefined;
  const cat = isRecord(value.catalogue) ? value.catalogue : undefined;
  const data = cat && isRecord(cat.data) ? cat.data : {};
  const id = str(value.id) || str(args.name);
  const title = str(cat?.name) || resolve.lora(id) || id;
  const slider = isRecord(data.slider)
    ? [str(data.slider.positive), str(data.slider.negative)].filter(Boolean)
    : [];
  const triggers = slider.length ? slider : strings(data.triggers);
  const status =
    value.available === true ? "Available" : value.available === false ? "Not Loaded" : "";
  return finish({
    context: title,
    badge: status || undefined,
    lines: [
      ["Name", title],
      ["Model", model ? resolve.model(model) : ""],
      ["Status", status],
      ["Strength", formatStrength(data.strength, data.strengthRange)],
      ["Role", str(data.role) ? toolTitle(str(data.role)) : ""],
      ["Base", str(data.base)],
      ["Triggers", triggers.join(", ")],
      ["Tags", strings(data.tags).slice(0, 10).join(", ")],
      ["Description", str(cat?.description)],
    ],
  });
}

function libraryInfo(args: Record<string, unknown>, value: unknown) {
  const kind = str(args.kind);
  const query = str(args.query);
  const action = str(args.action);
  const ctx = [kind && toolTitle(kind), query || (action && toolTitle(action))]
    .filter(Boolean)
    .join(" · ");
  if (isRecord(value) && isRecord(value.record)) {
    const rec = value.record;
    const name = str(rec.name) || str(rec.id);
    const history = list(value.history);
    return finish({
      context: name || ctx || undefined,
      badge: history.length ? count(history.length, "Version") : kind ? toolTitle(kind) : undefined,
      lines: [
        ["Name", name],
        ["Kind", str(rec.kind) ? toolTitle(str(rec.kind)) : ""],
        ["Description", str(rec.description)],
        ["Version", num(rec.version) !== undefined ? String(rec.version) : ""],
      ],
    });
  }
  const raw = Array.isArray(value) ? value : isRecord(value) ? list(value.items) : [];
  if (raw.length || Array.isArray(value) || (isRecord(value) && Array.isArray(value.items))) {
    const rows: ToolRow[] = raw.filter(isRecord).map((r) => {
      const data = isRecord(r.data) ? r.data : {};
      const badges = [
        str(data.kind) ? toolTitle(str(data.kind)) : "",
        str(data.role) ? toolTitle(str(data.role)) : "",
        str(data.base),
      ].filter(Boolean);
      return {
        title: str(r.name) || str(r.id),
        badges,
        detail: str(r.description) ? clip(str(r.description)) : undefined,
      };
    });
    return finish({
      context: ctx || undefined,
      badge: rows.length ? count(rows.length, "Record") : "No Records",
      rows,
    });
  }
  return undefined;
}

function charactersInfo(value: unknown) {
  if (Array.isArray(value)) {
    const chars = value.filter(isRecord);
    return finish({
      badge: chars.length ? count(chars.length, "Character") : "No Characters",
      rows: chars.map((c) => {
        const refs = ["face", "body", "scene", "angle", "expressions", "turnaround"].filter((k) =>
          num(c[k]),
        ).length;
        return {
          title: str(c.name) || `Character #${c.id ?? ""}`,
          badges: refs ? [count(refs, "Reference")] : undefined,
          detail: str(c.appearance) ? clip(str(c.appearance)) : undefined,
        };
      }),
    });
  }
  if (isRecord(value) && str(value.name)) {
    return finish({
      context: str(value.name),
      badge: "Saved",
      lines: [
        ["Name", str(value.name)],
        ["Appearance", str(value.appearance)],
      ],
    });
  }
  return undefined;
}

function queueInfo(
  name: string,
  args: Record<string, unknown>,
  value: unknown,
  resolve: ToolResolvers,
) {
  const row = (j: Record<string, unknown>): ToolRow => {
    const m = str(j.model);
    return {
      title: clip(str(j.prompt) || `${kindLabel(str(j.kind))} #${j.id ?? ""}`, 100),
      badges: [
        str(j.status) && statusLabel(str(j.status)),
        str(j.kind) && kindLabel(str(j.kind)),
        m && resolve.model(m),
      ].filter(Boolean),
    };
  };
  const action = str(args.action);
  if (name === "control_queue" && Array.isArray(value)) {
    const changed = value.filter(isRecord);
    return finish({
      context: action ? toolTitle(action) : undefined,
      badge: changed.length ? count(changed.length, "Job") : "No Jobs",
      rows: changed.map(row),
    });
  }
  if (!isRecord(value)) return undefined;
  if (name === "control_queue") {
    const cleared = num(value.cleared);
    // Pausing Dream answers with its hold alone; a queue's whole state tells of the queue.
    const holds =
      "held" in value || "paused" in value ? [value.held, value.paused] : [value.dreamHeld];
    return finish({
      context: action ? toolTitle(action) : undefined,
      badge:
        cleared !== undefined
          ? `${cleared} Cleared`
          : holds.includes(true)
            ? "Paused"
            : holds.includes(false)
              ? "Running"
              : "Done",
      lines: genericLines(value),
    });
  }
  if (isRecord(value.job))
    return finish({ badge: statusLabel(str(value.job.status)), rows: [row(value.job)] });
  const jobs = list(value.jobs).filter(isRecord);
  const waiting = list(value.waiting).filter(isRecord);
  const q = isRecord(value.queue) ? value.queue : {};
  const active = jobs.filter((j) => j.status === "running");
  const running = active.length;
  const paused = q.paused === true || q.held === true;
  const statusParts = [
    paused ? "Paused" : "",
    running ? `${running} Running` : "",
    waiting.length ? `${waiting.length} Waiting` : "",
  ].filter(Boolean);
  const rows = (waiting.length ? [...active, ...waiting] : jobs.slice(0, 10)).map(row);
  return finish({
    badge: statusParts.join(" · ") || (jobs.length ? count(jobs.length, "Recent Job") : "Idle"),
    lines: [
      ["Queue", paused ? "Paused" : "Running"],
      ...(q.dreamHeld === true ? [["Dream", "Paused"] as [string, string]] : []),
    ],
    rows,
  });
}

function comparisonsInfo(value: unknown, resolve: ToolResolvers) {
  if (!isRecord(value)) return undefined;
  if (Array.isArray(value.comparisons)) {
    const items = value.comparisons.filter(isRecord);
    return finish({
      badge: items.length ? count(items.length, "Comparison") : "None",
      rows: items.map((c) => ({
        title: str(c.title) || `Comparison #${c.id ?? ""}`,
        badges: [
          str(c.status) && statusLabel(str(c.status)),
          list(c.variants).length ? count(list(c.variants).length, "Variant") : "",
        ].filter(Boolean),
        detail: str(c.prompt) ? clip(str(c.prompt), 120) : undefined,
      })),
    });
  }
  // A comparison just queued answers with only its jobs.
  if (Array.isArray(value.jobIds))
    return finish({
      badge: value.jobIds.length ? `${count(value.jobIds.length, "Job")} Waiting` : "Created",
    });
  const variants = list(value.variants).filter(isRecord);
  if (variants.length || str(value.title)) {
    return finish({
      context: str(value.title) || undefined,
      badge: variants.length ? count(variants.length, "Variant") : undefined,
      rows: variants.map((v, i) => {
        const letter = String.fromCharCode(65 + i);
        const m = str(v.model);
        const label = str(v.label);
        return {
          title: `${letter} · ${label || (m ? resolve.model(m) : `Variant ${letter}`)}`,
          badges: [
            m && label ? resolve.model(m) : "",
            str(v.status) && statusLabel(str(v.status)),
          ].filter(Boolean),
        };
      }),
    });
  }
  return undefined;
}

function preferencesInfo(
  name: string,
  args: Record<string, unknown>,
  value: unknown,
  resolve: ToolResolvers,
) {
  if (!isRecord(value)) return undefined;
  const prefs = isRecord(value.preferences) ? value.preferences : {};
  const stats = isRecord(value.stats) ? value.stats : {};
  const m = (key: string) => {
    const id = str(prefs[key]);
    return id ? (SPEEDS[id] ?? resolve.model(id)) : "";
  };
  const made = [
    [num(stats.images), "Image", "Images"],
    [num(stats.videos), "Video", "Videos"],
    [num(stats.audio), "Audio", "Audio"],
  ] as const;
  const total = made.reduce((sum, [n]) => sum + (n ?? 0), 0);
  return finish({
    badge:
      name === "set_preferences"
        ? args.reset
          ? "Reset"
          : "Saved"
        : total
          ? count(total, "Item")
          : str(value.role)
            ? toolTitle(str(value.role))
            : undefined,
    lines: [
      ["Image Model", m("imageModel")],
      ["Image Model: Fast", m("imageModelFast")],
      ["Image Model: Quality", m("imageModelQuality")],
      ["Video Model", m("videoModel")],
      ["Video Model: Fast", m("videoModelFast")],
      ["Video Model: Quality", m("videoModelQuality")],
      ["Edit Model", m("editModel")],
      ["Text Model", m("textModel")],
      ["Uncensored Image Model", m("imageModelUncensored")],
      ["Uncensored Image Model: Fast", m("imageModelFastUncensored")],
      ["Uncensored Image Model: Quality", m("imageModelQualityUncensored")],
      ["Uncensored Text Model", m("textModelUncensored")],
      ["Uncensored Video Model", m("videoModelUncensored")],
      ["Uncensored Video Model: Fast", m("videoModelFastUncensored")],
      ["Uncensored Video Model: Quality", m("videoModelQualityUncensored")],
      ["Role", str(value.role) ? toolTitle(str(value.role)) : ""],
      [
        "Gallery",
        made
          .map(([n, one, many]) => (n ? count(n, one, many) : ""))
          .filter(Boolean)
          .join(" · "),
      ],
    ],
  });
}

function assistantInfo(name: string, value: unknown, resolve: ToolResolvers) {
  if (!isRecord(value)) return undefined;
  if (name === "suggest_loras") {
    const picks = list(value.loras).filter(isRecord);
    return finish({
      badge: picks.length ? count(picks.length, "Pick") : "No Picks",
      rows: picks.map((p) => {
        const id = str(p.name) || str(p.id);
        return {
          title: resolve.lora(id) || id,
          badges: [formatStrength(p.strength, undefined)].filter(Boolean),
          detail: str(p.reason) ? clip(str(p.reason)) : undefined,
        };
      }),
    });
  }
  if (name === "suggest_prompt") {
    const picks = list(value.motion ?? value.steps).filter(isRecord);
    return finish({
      badge: picks.length ? count(picks.length, "Idea") : undefined,
      rows: picks.map((s) => ({
        title: str(s.label) || "Suggestion",
        detail: str(s.request) || undefined,
      })),
    });
  }
  if (name === "rewrite_prompt" || name === "suggest_negative") {
    return finish({
      badge: name === "rewrite_prompt" ? "Rewritten" : "Ready",
      lines: [
        [name === "rewrite_prompt" ? "Prompt" : "Negative", str(value.text)],
        ["Negative", str(value.negative)],
      ],
    });
  }
  if (name === "inspect_image") {
    const issue = str(value.issue);
    return finish({
      badge: issue
        ? "Issue Found"
        : ({ clear: "No Issues", found: "Place Found", "not-found": "Not Found" }[
            str(value.status)
          ] ?? "Not Checked"),
      lines: [
        ["Issue", issue],
        ["Repair", str(value.repair)],
        ["Result", str(value.reason)],
      ],
    });
  }
  return undefined;
}

function genericInfo(argsJson: string | undefined, value: unknown): ToolInfo {
  const ctx = clip(toolLine(argsJson), 48) || undefined;
  if (Array.isArray(value)) {
    const rows: ToolRow[] = value.filter(isRecord).flatMap((item): ToolRow[] => {
      const title = itemLabel(item);
      const detail = str(item.description) || str(item.summary) || str(item.reason);
      return title ? [{ title, detail: detail ? clip(detail) : undefined }] : [];
    });
    return finish({
      context: ctx,
      badge: value.length ? count(value.length, "Item") : "None",
      rows: rows.length === value.length ? rows : undefined,
      lines: rows.length === value.length ? undefined : genericLines(value),
    });
  }
  if (isRecord(value)) {
    const mainList = Object.values(value).find((v) => Array.isArray(v) && v.length > 0) as
      | unknown[]
      | undefined;
    const badge = mainList
      ? count(mainList.length, "Item")
      : str(value.status)
        ? statusLabel(str(value.status))
        : num(value.count) !== undefined
          ? count(num(value.count)!, "Item")
          : undefined;
    return finish({ context: ctx, badge, lines: genericLines(value) });
  }
  return finish({ context: ctx, lines: genericLines(value) });
}

/** What several calls of one tool were each about, once each, for the line they fold into. */
export const runContext = (
  name: string,
  calls: { arguments?: string; result?: string }[],
  resolve: ToolResolvers,
) =>
  [
    ...new Set(calls.flatMap((c) => toolInfo(name, c.arguments, c.result, resolve).context ?? [])),
  ].join(", ");

/**
 * Turns any non-generation tool call and its JSON reply into a concise header context/badge plus
 * structured rows or readable lines so models, LoRAs, taste, dream and other tools show real info.
 */
export function toolInfo(
  name: string,
  argsJson: string | undefined,
  resultJson: string | undefined,
  resolve: ToolResolvers,
): ToolInfo {
  const args = parse(argsJson);
  const argObj = isRecord(args) ? args : {};
  const value = parse(resultJson);
  if (value === undefined) return { context: clip(toolLine(argsJson), 48) || undefined };
  if (isRecord(value) && typeof value.error === "string") return {};

  const specific = (() => {
    switch (name) {
      case "models":
        return modelsInfo(argObj, value, resolve);
      case "loras":
        return lorasInfo(argObj, value, resolve);
      case "library":
        return libraryInfo(argObj, value);
      case "taste":
      case "edit_taste":
      case "tidy_taste":
      case "rate_lora":
      case "refresh_taste":
        return tasteInfo(name, argObj, value, resolve);
      case "dream":
      case "judge_dream":
        return dreamInfo(name, argObj, value, resolve);
      case "project":
      case "edit_project":
      case "delete_project":
        return projectInfo(value, resolve);
      case "chat_presets":
        return presetsInfo(value, resolve);
      case "characters":
        return charactersInfo(value);
      case "queue":
      case "control_queue":
        return queueInfo(name, argObj, value, resolve);
      case "comparisons":
      case "variants":
        return comparisonsInfo(value, resolve);
      case "storyboard":
        return storyboardInfo(value);
      case "preferences":
      case "set_preferences":
        return preferencesInfo(name, argObj, value, resolve);
      case "suggest_loras":
      case "suggest_prompt":
      case "rewrite_prompt":
      case "suggest_negative":
      case "inspect_image":
        return assistantInfo(name, value, resolve);
      case "civitai":
      case "civitai_save":
        return civitaiInfo(argObj, value);
      case "reddit":
      case "reddit_look":
      case "reddit_save":
        return redditInfo(argObj, value);
      default:
        return undefined;
    }
  })();

  return specific ?? genericInfo(argsJson, value);
}
