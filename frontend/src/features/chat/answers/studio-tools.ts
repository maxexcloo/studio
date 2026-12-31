import type { ToolReader, ToolReaders } from "../../../app/tools/readers";
import {
  clip,
  finish,
  genericLines,
  kindLabel,
  list,
  num,
  statusLabel,
  str,
  strings,
  type ToolResolvers,
  type ToolRow,
  toolTitle,
} from "../../../app/tools/words";
import { count } from "../../../lib/values/format";
import { isRecord } from "../../../lib/values/is-record";
import { SPEEDS } from "../../../ui/menus/menu-items";

const formatStrength = (strength: unknown, range: unknown) => {
  const s = num(strength);
  const r = list(range).filter((x): x is number => typeof x === "number");
  if (s !== undefined && r.length === 2) return `${s} (${r[0]}–${r[1]})`;
  if (s !== undefined) return `Strength ${s}`;
  if (r.length === 2) return `${r[0]}–${r[1]}`;
  return "";
};

/** Chat presets as a call listed or changed them, the account's own before everyone's. */
function presetsInfo(value: unknown, resolve: ToolResolvers) {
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
      caps.references || caps.audioReferences ? "References" : "",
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

function voicesInfo(value: unknown) {
  if (!isRecord(value) || !Array.isArray(value.voices)) return undefined;
  const voices = value.voices.filter(isRecord);
  const starters = Array.isArray(value.starters) ? value.starters.map(str).filter(Boolean) : [];
  return finish({
    badge: voices.length ? count(voices.length, "Voice") : "No Voices",
    context: starters.length ? `Starters: ${starters.join(", ")}` : undefined,
    rows: voices.map((v) => ({
      title: str(v.name),
      detail: str(v.transcript) ? clip(str(v.transcript)) : undefined,
    })),
  });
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
      ["Video Model", m("videoModel")],
      ["Edit Model", m("editModel")],
      ["Text Model", m("textModel")],
      ["Upscale Model", m("upscaleEngine")],
      [
        "Prefer Uncensored",
        typeof value.preferUncensored === "boolean" ? (value.preferUncensored ? "On" : "Off") : "",
      ],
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

function assistantInfo(
  name: string,
  args: Record<string, unknown>,
  value: unknown,
  resolve: ToolResolvers,
) {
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
  if (name === "ideas") {
    const made = list(value.ideas).filter(isRecord);
    return finish({
      badge: made.length ? count(made.length, "Idea") : undefined,
      rows: made.map((idea) => ({
        title: str(idea.label) || "Idea",
        detail: str(idea.prompt) || undefined,
      })),
      lines: str(value.chosen) ? [["Chosen", str(value.chosen)]] : undefined,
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
  const versions = strings(value.variations);
  if (name === "rewrite_prompt" && versions.length)
    return finish({
      context: clip(str(args.vary), 48) || undefined,
      badge: count(versions.length, "Version"),
      lines: versions.map((text, i) => [`Version ${i + 1}`, text]),
    });
  if (name === "rewrite_prompt" || name === "suggest_negative") {
    return finish({
      badge: name === "rewrite_prompt" ? "Rewritten" : "Ready",
      lines: [
        [name === "rewrite_prompt" ? "Prompt" : "Negative", str(value.text)],
        ["Negative", str(value.negative)],
      ],
    });
  }
  if (name === "recreate_prompt") {
    const model = str(value.model) || str(args.generation_model);
    const seconds = num(value.seconds);
    return finish({
      context: model ? resolve.model(model) : undefined,
      badge: "Ready",
      lines: [
        ["Prompt", str(value.prompt)],
        ["Negative", str(value.negative)],
        ["Size", str(value.size).replace("x", " × ")],
        ["Length", seconds ? `${seconds} s` : ""],
        [
          "LoRAs",
          list(value.loras)
            .filter(isRecord)
            .map((l) => {
              const strength = num(l.strength);
              const title = str(l.title) || resolve.lora(str(l.name));
              return strength === undefined ? title : `${title} (${strength})`;
            })
            .join(", "),
        ],
      ],
    });
  }
  if (name === "write_character")
    return finish({
      context: str(value.name) || undefined,
      badge: "Not Saved",
      lines: [
        ["Name", str(value.name)],
        ["Appearance", str(value.appearance)],
      ],
    });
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

/** The page of the kind a collection holds most of, Images where none leads. */
const mostly = (kinds: unknown) => {
  const n = (kind: string) => Number(isRecord(kinds) && kinds[kind]) || 0;
  const [first] = ["image", "video", "audio"].sort((a, b) => n(b) - n(a));
  return first === "image" ? "/images" : "/videos";
};

const queue: ToolReader = {
  info: ({ name, args, value, resolve }) => queueInfo(name, args, value, resolve),
};
const preferences: ToolReader = {
  info: ({ name, args, value, resolve }) => preferencesInfo(name, args, value, resolve),
};
const assistant: ToolReader = {
  info: ({ name, args, value, resolve }) => assistantInfo(name, args, value, resolve),
};
/** How the tools of Studio's own and Chat's are read; any other's answer reads as whatever it holds. */
export const studioTools: ToolReaders = {
  characters: {
    info: ({ value }) => charactersInfo(value),
    links: ({ id, name }) =>
      typeof id === "number" && typeof name === "string"
        ? [{ label: name, href: `/settings/characters?q=${encodeURIComponent(name)}` }]
        : [],
  },
  chat_presets: {
    info: ({ value, resolve }) => presetsInfo(value, resolve),
    links: () => [{ label: "Chat Settings", href: "/settings/chat" }],
  },
  control_queue: queue,
  gallery: {
    links: ({ count, id, kinds, name }) =>
      typeof id === "string" && typeof name === "string" && typeof count === "number"
        ? [{ label: name, href: `${mostly(kinds)}?view=collection:${id}` }]
        : [],
  },
  ideas: assistant,
  inspect_image: assistant,
  library: { info: ({ args, value }) => libraryInfo(args, value) },
  loras: { info: ({ args, value, resolve }) => lorasInfo(args, value, resolve) },
  models: { info: ({ args, value, resolve }) => modelsInfo(args, value, resolve) },
  preferences,
  queue,
  recreate_prompt: assistant,
  rewrite_prompt: assistant,
  set_preferences: preferences,
  suggest_loras: assistant,
  suggest_negative: assistant,
  suggest_prompt: assistant,
  write_character: assistant,
  voices: {
    info: ({ value }) => voicesInfo(value),
    links: ({ media, name }) =>
      typeof media === "number" && typeof name === "string"
        ? [{ label: name, href: `/videos/${media}` }]
        : [],
  },
};
