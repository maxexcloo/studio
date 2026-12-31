import type { PluginReaders, ToolLink, ToolReader } from "../../app/tools/readers";
import {
  clip,
  finish,
  genericLines,
  kindLabel,
  list,
  num,
  str,
  strings,
  type ToolResolvers,
  toolTitle,
  records,
} from "../../app/tools/words";
import { count } from "../../lib/values/format";
import { isRecord } from "../../lib/values/is-record";

function dreamInfo(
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
    const paused = value.paused === true;
    const counts = isRecord(value.counts) ? value.counts : {};
    const line = (kind: "image" | "video") => {
      const deck = counts[kind];
      const quota = value[kind];
      return [
        isRecord(deck) ? `${num(deck.ready) ?? 0} Ready` : "",
        isRecord(quota) ? `${num(quota.used) ?? 0} of ${num(quota.limit) ?? 0} Today` : "",
      ]
        .filter(Boolean)
        .join(" · ");
    };
    return finish({
      context: "Status",
      badge: paused ? "Paused" : `${num(value.ready) ?? 0} Ready`,
      lines: [
        ["State", paused ? "Paused" : "Running"],
        ["Images", line("image")],
        ["Videos", line("video")],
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

function projectInfo(value: unknown, resolve: ToolResolvers) {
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

/** Dream itself, or what it suggests, as the call read them. */
const dreamLinks = (value: Record<string, unknown>): ToolLink[] => {
  if (Array.isArray(value.proposals))
    return [{ label: "Suggestions", href: "/dream-settings/suggestions" }];
  if (Array.isArray(value.cards) || isRecord(value.image) || isRecord(value.video))
    return [{ label: "Open Dream", href: "/dream" }];
  return [];
};
const projectLinks = (value: Record<string, unknown>): ToolLink[] =>
  records(value.projects, value, (p) => !!p.name).map((p) => ({
    label: p.name!,
    href: `/dream-settings/projects?project=${p.id}`,
  }));

const project: ToolReader["info"] = ({ value, resolve }) => projectInfo(value, resolve);
const dream: ToolReader["info"] = ({ name, args, value, resolve }) =>
  dreamInfo(name, args, value, resolve);
export default {
  delete_discards: {},
  delete_project: { info: project },
  dream: { info: dream, links: dreamLinks },
  dream_variations: {},
  edit_project: { info: project, links: projectLinks },
  judge_dream: { info: dream },
  project: { info: project, links: projectLinks },
} satisfies PluginReaders<"dream">;
