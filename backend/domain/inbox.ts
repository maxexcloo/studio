import { createHash, randomUUID } from "node:crypto";

import {
  type Accepted,
  type Inbox,
  type Proposal,
  type ProposalChange,
  type ProposalKind,
  maxDismissReason,
} from "../../shared/inbox.ts";
import {
  type Project,
  type ProjectBriefTextField,
  type ProjectStats,
  anyConstraints,
  briefLabels,
  briefSummary,
  maxProjectBrief,
  maxProjectName,
  projectBriefTextFields,
} from "../../shared/projects.ts";
import { maxTasteRule } from "../../shared/taste.ts";
import {
  readRuntimeDocument,
  runtimeTransaction,
  writeRuntimeDocument,
} from "../persistence/runtime.ts";
import { promptInstruction } from "../prompting/prompt-instructions.ts";
import type { ChatNotes } from "./chat-notes.ts";
import { failure } from "./direct-route.ts";
import type { DreamItem } from "./dream.ts";
import type { Issue } from "./issues.ts";
import { type Projects, mergedConstraints, projectPatch, stylesWithChoice } from "./projects.ts";
import { type ReflectionItem, samenessOf } from "./reflection.ts";
import type { Adoption, PromptWriter, Taste } from "./taste.ts";
import { americanEnglish } from "./writing-standard.ts";

/** A proposal as stored: its evidence by result id, and what it proposes as a key to snooze. */
type Stored = Omit<Proposal<never>, "evidence" | "drafts"> & {
  key: string;
  evidence: string[];
  sourceChat?: string;
};
/** An accepted proposal, with what Undo takes back. */
interface AcceptedRecord {
  id: string;
  title: string;
  at: string;
  undo: {
    /** A project it made, or changed (`change`, the change's id). */
    projectId?: string;
    chat?: { id: string; at: string };
    change?: string;
    revision?: string;
    rule?: string;
    /** What accepting the rule added to Taste. */
    adoption?: Adoption;
  };
}
interface InboxRecord {
  proposals: Stored[];
  /** Newest first. */
  accepted: AcceptedRecord[];
  /** Dismissed proposals' keys, each proposed again only after `until`. */
  snoozed: { key: string; until: string }[];
  /** What the person turned down, newest first, with any reason they gave, which the text model reads. */
  reasons: { title: string; reason: string }[];
  /** Proposals declined within `limits.declinedMs`, newest first, with their drafts kept for Undo. */
  declined?: { proposal: Stored; index: number; at: string; reason: string }[];
  /** The projects Dream proposed lately, newest first, which the text model reads to avoid repeats. */
  suggested?: { name: string; description: string }[];
  /** When the latest batch began, and how many proposals Dream made on its latest day. */
  batchAt?: string;
  made?: { day: string; count: number };
}
/** The assistant gateway (assistant.ts), as Dream uses it. */
interface InboxWriter {
  model(call: string, explicit: boolean, writer: PromptWriter): Promise<string>;
  chat(request: {
    model: string;
    call: string;
    messages: { role: "system" | "user"; content: string }[];
    temperature?: number;
    maxTokens?: number;
  }): Promise<{ text: string }>;
}

/**
 * Batches start at most every `batchMs` while Studio is idle; Dream makes at most `daily`
 * proposals a day, keeps `pending` waiting and `perProject` per project. A dismissal snoozes for
 * `snoozeMs`. Undo reaches the latest `accepted`, and a declined proposal for `declinedMs`, past its
 * banner; the text model reads the latest `reasons`.
 */
const limits = {
  batchMs: 6 * 3_600_000,
  daily: 8,
  pending: 12,
  perProject: 2,
  snoozeMs: 14 * 86_400_000,
  declinedMs: 60_000,
  accepted: 20,
  reasons: 20,
  suggested: 30,
};
/**
 * Chats come from the newest `from` liked images, and ideas from `from` drawn across their history,
 * once there are `after`.
 */
const likes = { from: 40, after: 6 };
/**
 * Pacing weighs projects with at least `judged` judged results: keeping under `low` of them
 * proposes a pause, `high` or more more turns. Brief edits need `misses` misses or `keeps` keeps.
 */
const pacing = { judged: 12, low: 0.2, high: 0.6, read: 80 };
const edits = { misses: 3, keeps: 4, read: 60, fields: projectBriefTextFields };
const variety = "vary the setting, pose, framing and lighting from one result to the next";
const evidenceShown = 6;
const whyCharacters = 160;

const clean = (value: unknown, limit: number) =>
  String(typeof value === "string" ? value : "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, limit);
const lower = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();
const revisionOf = (record: object) =>
  createHash("sha256").update(JSON.stringify(record)).digest("hex");
const parsed = (text: string): Record<string, unknown> | null => {
  try {
    return JSON.parse(/\{[\s\S]*\}/.exec(text)?.[0] || "");
  } catch {
    return null;
  }
};
/** The results a reply numbered from 1, as ids, once each. */
const numbered = (value: unknown, items: { id?: string }[]) => [
  ...new Set(
    (Array.isArray(value) ? value : []).flatMap((number: unknown) => {
      const id = Number.isInteger(number) ? items[(number as number) - 1]?.id : undefined;
      return id ? [String(id)] : [];
    }),
  ),
];
function imageEvidence(item: DreamItem) {
  const context = item.resultSet?.context;
  const details = (["character", "outfit", "scene"] as const).flatMap((kind) => {
    const named = context?.[kind];
    return named ? [`${kind}: ${clean(named.name, 60)}. ${clean(named.description, 120)}`] : [];
  });
  const caption = clean(item.caption?.text, 200);
  return [clean(item.prompt, 400), ...(caption ? [`Caption: ${caption}`] : []), ...details].join(
    " | ",
  );
}

const nameWords = (name: string) =>
  new Set(
    lower(name)
      .split(/[^a-z0-9]+/)
      .filter((word) => word.length > 2 && !["and", "for", "the", "with"].includes(word)),
  );
/** Whether two sets share at least half of the smaller one. */
const overlaps = (a: Set<string>, b: Set<string>) => {
  const shared = [...a].filter((entry) => b.has(entry)).length;
  return shared > 0 && shared * 2 >= Math.min(a.size, b.size);
};

/**
 * The usable ideas in the text model's reply: projects recurring in at least three of the `liked`
 * results it numbered from 1. An idea goes when half its name's words are in one of `names`
 * (the account's projects and recent suggestions) or an earlier idea's, or half its images are
 * an earlier idea's.
 */
export function ideasFrom(
  reply: Record<string, unknown> | null,
  { liked, names, at }: { liked: { id?: string }[]; names: string[]; at: string },
): Stored[] {
  const named = names.map(nameWords);
  const shown: Set<string>[] = [];
  const list = (key: string) => (Array.isArray(reply?.[key]) ? (reply![key] as any[]) : []);
  const projects = list("projects").flatMap((entry): Stored[] => {
    const name = clean(entry?.name, maxProjectName + 1);
    const description = clean(entry?.description, maxProjectBrief + 1);
    const styles = clean(entry?.styles, maxProjectBrief + 1);
    const evidence = numbered(entry?.results, liked);
    const words = nameWords(name);
    if (
      !name ||
      name.length > maxProjectName ||
      !description ||
      description.length > maxProjectBrief ||
      styles.length > maxProjectBrief ||
      evidence.length < 3 ||
      named.some((other) => overlaps(words, other)) ||
      shown.some((other) => overlaps(new Set(evidence), other))
    )
      return [];
    named.push(words);
    shown.push(new Set(evidence));
    return [
      {
        id: randomUUID(),
        key: `project:${lower(name)}`,
        kind: "project",
        title: name,
        why: clean(entry?.why, whyCharacters) || `A theme in ${evidence.length} images you liked`,
        at,
        change: {
          project: {
            name,
            brief: { description, styles, avoid: "" },
            constraints: anyConstraints(),
          },
        },
        evidence,
      },
    ];
  });
  return projects;
}

/**
 * The usable brief edits in the text model's reply: one field of one of the numbered `projects`,
 * rewritten whole within a brief's length and different from now.
 */
function editsFrom(
  reply: Record<string, unknown> | null,
  {
    projects,
    results,
    at,
  }: {
    projects: Pick<Project, "id" | "name" | "brief">[];
    results: { id?: string }[];
    at: string;
  },
): Stored[] {
  const seen = new Set<string>();
  return (Array.isArray(reply?.edits) ? (reply!.edits as any[]) : []).flatMap((entry): Stored[] => {
    const project = Number.isInteger(entry?.project) ? projects[entry.project - 1] : undefined;
    const field = String(entry?.field || "") as ProjectBriefTextField;
    const text = clean(entry?.text, maxProjectBrief + 1);
    if (
      !project ||
      !edits.fields.includes(field) ||
      text.length > maxProjectBrief ||
      lower(text) === lower(String(project.brief[field] || "")) ||
      seen.has(project.id)
    )
      return [];
    seen.add(project.id);
    return [
      {
        id: randomUUID(),
        key: `brief:${project.id}:${field}`,
        kind: "brief",
        title: `Edit ${project.name}'s ${briefLabels[field]}`,
        why: clean(entry?.why, whyCharacters) || "From its recent results",
        at,
        projectId: project.id,
        change: { brief: { [field]: text } },
        evidence: numbered(entry?.results, results),
      },
    ];
  });
}

/**
 * Dream › Projects' Inbox, per account in the runtime document store as `inbox:<ownerId>`: while
 * Studio is idle, Dream proposes new projects from what recurs in liked results, brief
 * edits from a project's misses and keeps, rules from recurring issues (domain/issues.ts) and
 * pacing from how each project's results fare, in batches under daily and per-project caps.
 * Changes wait for the person to accept them.
 * A dismissal snoozes a proposal and teaches the next batch, with any reason given.
 */
export function createInbox(options: {
  dataDir: string;
  projects: Projects;
  taste: Pick<Taste, "adopt" | "adopted" | "unadopt">;
  /** The account's recurring issues with a suggested rule. */
  issues(ownerId: string): Issue[];
  writer: InboxWriter | null;
  /** The owner's text writer (account-policy.ts `promptWriter`). */
  text(ownerId: string): PromptWriter;
  /** Whether the text model is reachable. */
  online(): Promise<boolean>;
  likeness(a: DreamItem, b: DreamItem): number | undefined;
  /** Dream's results and samples (domain/dream.ts). */
  dream: {
    liked(ownerId: string, limit: number): DreamItem[];
    /** `limit` liked images drawn across their ages and past use. */
    likedSpread(ownerId: string, limit: number): Promise<DreamItem[]>;
    projectStats(ownerId: string): Record<string, ProjectStats<DreamItem>>;
    projectResults(
      ownerId: string,
      projectId: string,
      limit: number,
      discarded?: boolean,
    ): DreamItem[];
    drafts(ownerId: string, proposalId: string): DreamItem[];
    promote(ownerId: string, proposalId: string, projectId: string): void;
    detachProject(ownerId: string, projectId: string): Promise<void>;
    dropDrafts(ownerId: string, keep: Set<string>): Promise<void>;
  };
  /** The owner's results with these ids, as lists show them. */
  items(ownerId: string, ids: string[]): DreamItem[];
  notes: Pick<ChatNotes, "untie">;
  now?: () => number;
}) {
  const { projects, now = Date.now } = options;
  const name = (ownerId: string) => `inbox:${ownerId}`;
  const load = (ownerId: string): InboxRecord => ({
    proposals: [],
    accepted: [],
    snoozed: [],
    reasons: [],
    ...(readRuntimeDocument(options.dataDir, name(ownerId)) as Partial<InboxRecord> | undefined),
  });
  const save = (ownerId: string, record: InboxRecord) =>
    writeRuntimeDocument(options.dataDir, name(ownerId), record);
  const stamp = () => new Date(now()).toISOString();
  const today = () => new Date(now()).toDateString();
  const projectOf = (ownerId: string, id?: string) =>
    projects.list(ownerId).find((project) => project.id === id);
  const undoable = (record: InboxRecord) =>
    (record.declined || []).filter((entry) => now() - Date.parse(entry.at) < limits.declinedMs);
  const keep = (record: InboxRecord) =>
    new Set(
      [...record.proposals, ...undoable(record).map((entry) => entry.proposal)]
        .filter((entry) => entry.kind === "project")
        .map((entry) => entry.id),
    );
  /** Whether a proposal still applies: its project and rule are as it found them. */
  function current(ownerId: string, proposal: Stored) {
    if (proposal.sourceChat && Object.hasOwn(projects.chats(ownerId), proposal.sourceChat))
      return false;
    if (proposal.kind === "brief" || proposal.kind === "pacing")
      return Boolean(projectOf(ownerId, proposal.projectId));
    if (proposal.kind === "rule")
      return !options.taste.adopted(ownerId, proposal.change.rule || "");
    return true;
  }
  /** The waiting proposals that still apply, with their evidence and samples. */
  function read(ownerId: string): Inbox<DreamItem> {
    const record = load(ownerId);
    const proposals = record.proposals.filter((entry) => current(ownerId, entry));
    const found = new Map(
      options
        .items(
          ownerId,
          proposals.flatMap((entry) => entry.evidence),
        )
        .map((item) => [String(item.id), item]),
    );
    return {
      proposals: proposals.map(({ key: _key, sourceChat, evidence, ...proposal }) => ({
        ...proposal,
        evidence: evidence.flatMap((id) => (found.has(id) ? [found.get(id)!] : [])),
        ...(proposal.kind === "project" && !sourceChat
          ? { drafts: options.dream.drafts(ownerId, proposal.id) }
          : {}),
      })),
    };
  }
  /** Adds the proposals that aren't snoozed or waiting already, within the caps; answers how many. */
  function offer(record: InboxRecord, found: Stored[]) {
    const live = record.snoozed.filter((entry) => Date.parse(entry.until) > now());
    const snoozed = new Set(live.map((entry) => entry.key));
    let added = 0;
    for (const proposal of found) {
      if (record.made?.day !== today()) record.made = { day: today(), count: 0 };
      if (record.made.count >= limits.daily || record.proposals.length >= limits.pending) break;
      if (snoozed.has(proposal.key) || record.proposals.some((entry) => entry.key === proposal.key))
        continue;
      const sameProject = record.proposals.filter(
        (entry) => proposal.projectId && entry.projectId === proposal.projectId,
      );
      if (sameProject.length >= limits.perProject) continue;
      record.proposals.push(proposal);
      if (proposal.change.project)
        record.suggested = [
          {
            name: proposal.change.project.name,
            description: proposal.change.project.brief.description,
          },
          ...(record.suggested ?? []),
        ].slice(0, limits.suggested);
      record.made.count++;
      added++;
    }
    return added;
  }
  /** Pausing a project that keeps little, more turns for one that keeps much, and variety. */
  function pacingFor(ownerId: string): Stored[] {
    const stats = options.dream.projectStats(ownerId);
    const at = stamp();
    return projects.list(ownerId).flatMap((project): Stored[] => {
      if (project.paused) return [];
      const { kept = 0, discarded = 0, review = null } = stats[project.id] || {};
      const judged = kept + discarded;
      const rate = judged ? kept / judged : 0;
      const base = { id: randomUUID(), kind: "pacing" as const, at, projectId: project.id };
      const reviewed = review === null ? "" : `, reviews average ${review}`;
      const found: Stored[] = [];
      if (judged >= pacing.judged && rate < pacing.low)
        found.push({
          ...base,
          key: `pacing:${project.id}:pause`,
          title: `Disable ${project.name}`,
          why: `You kept ${kept} of its last ${judged} results${reviewed}`,
          change: { paused: true },
          evidence: options.dream
            .projectResults(ownerId, project.id, pacing.read, true)
            .filter((item) => item.dream?.state === "discarded")
            .slice(0, evidenceShown)
            .map((item) => String(item.id)),
        });
      if (judged >= pacing.judged && rate >= pacing.high && !project.favoured)
        found.push({
          ...base,
          id: randomUUID(),
          key: `pacing:${project.id}:favour`,
          title: `Give ${project.name} Higher Priority`,
          why: `You kept ${kept} of its last ${judged} results${reviewed}`,
          change: { favoured: true },
          evidence: (stats[project.id]?.results || [])
            .slice(0, evidenceShown)
            .map((item) => String(item.id)),
        });
      const sameness = samenessOf(
        options.dream.projectResults(ownerId, project.id, pacing.read) as ReflectionItem[],
        (a, b) => options.likeness(a as DreamItem, b as DreamItem),
      );
      if (sameness.converging && !lower(project.brief.description).includes(variety))
        found.push({
          ...base,
          id: randomUUID(),
          key: `pacing:${project.id}:vary`,
          title: `Vary ${project.name}`,
          why: "Its recent results look alike",
          change: {
            brief: {
              description: [project.brief.description, variety]
                .filter(Boolean)
                .join("\n")
                .slice(0, maxProjectBrief),
            },
          },
          evidence: sameness.examples.map((example) => example.id),
        });
      return found;
    });
  }
  /** A rule for each recurring issue that suggests one. */
  function rulesFor(ownerId: string): Stored[] {
    const at = stamp();
    return options.issues(ownerId).flatMap((issue): Stored[] =>
      issue.rule
        ? [
            {
              id: randomUUID(),
              key: `rule:${lower(issue.rule)}`,
              kind: "rule",
              title: issue.rule,
              why: `${issue.issue}: seen ${issue.count} ${issue.count === 1 ? "time" : "times"}`,
              at,
              change: { rule: issue.rule },
              evidence: issue.examples.map((example) => example.id),
            },
          ]
        : [],
    );
  }
  /** A clean, descriptive project name from a chat's series, set or result title. */
  const genericProjectTitles = new Set([
    "comparison",
    "generation",
    "generations",
    "results",
    "test",
    "test set",
    "untitled",
    "untitled generation",
    "untitled set",
  ]);
  const chatProjectName = (item: DreamItem) => {
    const candidates = [
      item.resultSet?.context?.series,
      item.resultSet?.title,
      item.title,
      item.resultSet?.context?.character?.name,
    ];
    for (const candidate of candidates) {
      const stripped = clean(candidate, maxProjectName)
        .replace(/(?:\s*(?:[-–—]?\s*(?:part|batch|set|round|#)\s*|\s+))\d+$/i, "")
        .trim();
      if (stripped && !genericProjectTitles.has(lower(stripped))) return stripped;
    }
    return "";
  };
  /** A chat earns a proposal when the account liked results from separate runs. */
  function chatsFor(ownerId: string, liked: DreamItem[]): Stored[] {
    const attached = projects.chats(ownerId);
    const names = new Set(projects.list(ownerId).map((project) => lower(project.name)));
    const chats = new Map<string, Map<string, DreamItem>>();
    for (const item of liked) {
      const chat = item.chat?.conversationId;
      const run = item.resultSet?.id || item.jobId;
      if (!chat || !run || !item.id || !item.prompt || item.rating !== "liked") continue;
      if (Object.hasOwn(attached, chat)) continue;
      const runs = chats.get(chat) ?? new Map<string, DreamItem>();
      if (!runs.has(run)) runs.set(run, item);
      chats.set(chat, runs);
    }
    const found: Stored[] = [];
    for (const [sourceChat, runs] of chats) {
      const evidence = [...runs.values()];
      if (evidence.length < 2) continue;
      const [first] = evidence;
      const subject = first.resultSet?.context?.character?.name;
      const title = chatProjectName(first);
      if (!title || names.has(lower(title))) continue;
      names.add(lower(title));
      found.push({
        id: randomUUID(),
        key: `chat:${sourceChat}`,
        kind: "project",
        sourceChat,
        title: `Create Project: ${title}`,
        why: `You liked results from ${evidence.length} separate generations in this chat.`,
        at: stamp(),
        change: {
          project: {
            name: title,
            brief: { description: clean(subject, maxProjectBrief), styles: "", avoid: "" },
            constraints: anyConstraints(),
          },
        },
        evidence: evidence.slice(0, evidenceShown).map((item) => String(item.id)),
      });
    }
    return found.slice(0, 2);
  }
  /** What the person turned down, for the text model. */
  const declined = (record: InboxRecord) =>
    record.reasons.length
      ? [
          "They turned these down; propose nothing like them:",
          ...record.reasons.map(({ title, reason }) => `- ${title}${reason ? `: ${reason}` : ""}`),
        ]
      : [];
  /** New projects from what recurs in liked images drawn across the account's history. */
  async function ideasFor(ownerId: string, record: InboxRecord, writer: InboxWriter) {
    const liked = await options.dream.likedSpread(ownerId, likes.from);
    if (liked.length < likes.after) return null;
    const list = projects.list(ownerId);
    const suggested = [
      ...record.proposals.flatMap(({ change: { project } }) =>
        project ? [{ name: project.name, description: project.brief.description }] : [],
      ),
      ...(record.suggested ?? []),
    ].filter(
      (entry, index, all) =>
        all.findIndex((other) => lower(other.name) === lower(entry.name)) === index,
    );
    const { text } = await writer.chat({
      call: "dream",
      model: await writer.model("dream", false, options.text(ownerId)),
      messages: [
        {
          role: "system",
          content: promptInstruction("suggest-projects", { americanEnglish }),
        },
        {
          role: "user",
          content: [
            "Liked images:",
            ...liked.map((item, index) => `[${index + 1}] ${imageEvidence(item)}`),
            "Their projects:",
            ...(list.length
              ? list.map((project) => `- ${project.name}: ${briefSummary(project.brief)}`)
              : ["(none yet)"]),
            ...(suggested.length
              ? [
                  "Recently suggested:",
                  ...suggested.map(({ name, description }) => `- ${name}: ${description}`),
                ]
              : []),
            ...declined(record),
          ].join("\n"),
        },
      ],
      temperature: 0.8,
      maxTokens: 2500,
    });
    return ideasFrom(parsed(text), {
      liked,
      names: [...list.map((project) => project.name), ...suggested.map((entry) => entry.name)],
      at: stamp(),
    });
  }
  /** Brief edits for projects whose results keep missing, or whose keeps share something. */
  async function editsFor(ownerId: string, record: InboxRecord, writer: InboxWriter) {
    const results: DreamItem[] = [];
    const sections: string[] = [];
    const weighed: Project[] = [];
    for (const project of projects.list(ownerId)) {
      if (project.paused) continue;
      const own = options.dream.projectResults(ownerId, project.id, edits.read, true);
      const misses = own.filter((item) => item.review?.miss);
      const keeps = own.filter((item) => item.dream?.state === "kept");
      const discards = own.filter((item) => item.dream?.state === "discarded");
      if (misses.length < edits.misses && keeps.length < edits.keeps) continue;
      weighed.push(project);
      const line = (item: DreamItem, text: string) => {
        results.push(item);
        return `  [${results.length}] ${text}`;
      };
      sections.push(
        `Project ${weighed.length}: ${project.name}`,
        ...edits.fields.map((field) => `  ${field}: ${project.brief[field] || "(empty)"}`),
        ...(misses.length ? ["Misses the brief:"] : []),
        ...misses.slice(0, 8).map((item) => line(item, clean(item.review!.miss, 200))),
        ...(keeps.length ? ["Kept:"] : []),
        ...keeps.slice(0, 8).map((item) => line(item, clean(item.prompt, 300))),
        ...(discards.length ? ["Discarded:"] : []),
        ...discards.slice(0, 6).map((item) => line(item, clean(item.prompt, 300))),
      );
    }
    if (!weighed.length) return null;
    const { text } = await writer.chat({
      call: "dream",
      model: await writer.model("dream", false, options.text(ownerId)),
      messages: [
        {
          role: "system",
          content: promptInstruction("suggest-brief-edits", {
            americanEnglish,
          }),
        },
        { role: "user", content: [...sections, ...declined(record)].join("\n") },
      ],
      temperature: 0.3,
      maxTokens: 2000,
    });
    return editsFrom(parsed(text), {
      projects: weighed,
      results,
      at: stamp(),
    });
  }
  /** The proposal waiting under this id, or a 404. */
  function find(record: InboxRecord, id: string) {
    const proposal = record.proposals.find((entry) => entry.id === id);
    if (!proposal) throw failure("That proposal is no longer in the Inbox.", 404);
    return proposal;
  }
  /** What an edited proposal applies, checked for its kind; the proposal's own where unedited. */
  function changeOf(proposal: Stored, edited?: ProposalChange): ProposalChange {
    if (!edited) return proposal.change;
    const kind: ProposalKind = proposal.kind;
    if (kind === "project") {
      const patch = projectPatch(edited.project);
      if (!patch.name) throw failure("Name the project.", 400);
      const proposed = proposal.change.project!;
      return {
        project: {
          name: patch.name,
          brief: { ...proposed.brief, ...patch.brief },
          constraints: mergedConstraints(proposed.constraints, patch.constraints),
          ...(patch.animationTheme && { animationTheme: patch.animationTheme }),
        },
      };
    }
    if (kind === "brief" || (kind === "pacing" && proposal.change.brief)) {
      const keys = Object.keys(proposal.change.brief || {});
      const { brief = {} } = projectPatch({ brief: edited.brief });
      if (Object.keys(brief).some((key) => !keys.includes(key)))
        throw failure("Edit only the fields the proposal changes.", 400);
      return { ...proposal.change, brief };
    }
    if (kind === "rule") {
      const rule = clean(edited.rule, maxTasteRule + 1);
      if (!rule || rule.length > maxTasteRule)
        throw failure(`Write the rule in at most ${maxTasteRule} characters.`, 400);
      return { rule };
    }
    return proposal.change;
  }
  /** Applies a proposal's change, answering what Undo takes back. */
  function apply(
    ownerId: string,
    proposal: Stored,
    change: ProposalChange,
  ): AcceptedRecord["undo"] {
    if (proposal.kind === "project") {
      const project = projects.create(ownerId, projectPatch(change.project), proposal.why);
      options.dream.promote(ownerId, proposal.id, project.id);
      const id = proposal.sourceChat;
      if (id) projects.attach(ownerId, id, project.id);
      const chat = id ? { id, at: projects.chats(ownerId)[id].at } : undefined;
      return { projectId: project.id, revision: revisionOf(project), ...(chat && { chat }) };
    }
    if (proposal.kind === "brief" || proposal.kind === "pacing") {
      const previous = projectOf(ownerId, proposal.projectId)?.previous?.change;
      const patch = projectPatch({
        ...(change.brief ? { brief: change.brief } : {}),
        ...(change.paused !== undefined ? { paused: change.paused } : {}),
        ...(change.favoured !== undefined ? { favoured: change.favoured } : {}),
      });
      const project = projects.update(ownerId, proposal.projectId!, patch, "dream", proposal.why);
      const changeId = project.previous?.change;
      if (!changeId || changeId === previous)
        throw failure("The project already has that change.", 409);
      return { projectId: project.id, change: changeId };
    }
    const rule = change.rule!;
    return { rule, adoption: options.taste.adopt(ownerId, rule) };
  }
  function rememberAccepted(
    record: InboxRecord,
    { id, title }: Stored,
    undo: AcceptedRecord["undo"],
  ) {
    record.proposals = record.proposals.filter((entry) => entry.id !== id);
    record.accepted = [{ id, title, at: stamp(), undo }, ...record.accepted].slice(
      0,
      limits.accepted,
    );
  }
  async function removeProject(ownerId: string, projectId: string) {
    await options.dream.detachProject(ownerId, projectId);
    options.notes.untie(ownerId, projectId);
    projects.remove(ownerId, projectId);
  }
  /**
   * Takes proposals out of the Inbox, snoozed, noting the reason; their samples go once Undo can no
   * longer bring them back.
   */
  async function dismiss(ownerId: string, ids: string[] | "all", reason = "") {
    const record = load(ownerId);
    const gone = ids === "all" ? record.proposals : ids.map((id) => find(record, id));
    const until = new Date(now() + limits.snoozeMs).toISOString();
    const words = clean(reason, maxDismissReason);
    record.declined = [
      ...gone.map((proposal) => ({
        proposal,
        index: record.proposals.indexOf(proposal),
        at: stamp(),
        reason: words,
      })),
      ...undoable(record),
    ];
    record.proposals = record.proposals.filter((entry) => !gone.includes(entry));
    record.snoozed = [
      ...record.snoozed.filter(
        (entry) => Date.parse(entry.until) > now() && !gone.some((g) => g.key === entry.key),
      ),
      ...gone.map((entry) => ({ key: entry.key, until })),
    ];
    record.reasons = [
      ...gone.map((entry) => ({ title: entry.title, reason: words })),
      ...record.reasons,
    ].slice(0, limits.reasons);
    save(ownerId, record);
    await options.dream.dropDrafts(ownerId, keep(record));
    return read(ownerId);
  }

  return {
    read,
    /** The new projects waiting in the Inbox, which Dream samples. */
    drafts: (ownerId: string) =>
      load(ownerId).proposals.flatMap((entry) =>
        entry.kind === "project" && !entry.sourceChat && entry.change.project
          ? [{ id: entry.id, project: entry.change.project }]
          : [],
      ),
    /**
     * A batch, at most every `limits.batchMs`: pacing and rules, then the text model's ideas and
     * brief edits while there is room. Answers whether it asked the text model.
     */
    async propose(ownerId: string) {
      await options.dream.dropDrafts(ownerId, keep(load(ownerId)));
      const record = load(ownerId);
      if (now() - (Date.parse(record.batchAt || "") || 0) < limits.batchMs) return false;
      // Stamped first, so a failed batch waits too.
      record.batchAt = stamp();
      record.proposals = record.proposals.filter((entry) => current(ownerId, entry));
      const liked = options.dream.liked(ownerId, likes.from);
      offer(record, [...chatsFor(ownerId, liked), ...pacingFor(ownerId), ...rulesFor(ownerId)]);
      save(ownerId, record);
      const writer = options.writer;
      const room = (latest: InboxRecord) =>
        latest.proposals.length < limits.pending &&
        (latest.made?.day !== today() || latest.made.count < limits.daily);
      if (!writer || !room(record) || !(await options.online())) return false;
      // Each answer joins the Inbox as it is then, which the person may have changed meanwhile.
      const asked = async (ask: typeof editsFor) => {
        const found = room(load(ownerId)) ? await ask(ownerId, load(ownerId), writer) : null;
        if (!found) return false;
        const latest = load(ownerId);
        offer(latest, found);
        save(ownerId, latest);
        return true;
      };
      const ideas = await asked(ideasFor);
      const briefs = await asked(editsFor);
      return ideas || briefs;
    },
    /**
     * A comparison's pick on one axis of a project's work proposes it for the project's styles,
     * replacing an earlier pick on that axis; answers the project, or null where nothing changes.
     */
    picked(ownerId: string, projectId: string, axis: string, choice: string, by: "chat" | "you") {
      const project = projectOf(ownerId, projectId);
      if (!project) return null;
      const styles = stylesWithChoice(project.brief.styles, axis, choice);
      if (styles === project.brief.styles) return null;
      const record = load(ownerId);
      const key = `pick:${project.id}:${lower(axis)}`;
      record.proposals = [
        ...record.proposals.filter((entry) => entry.key !== key),
        {
          id: randomUUID(),
          key,
          kind: "brief",
          title: `Edit ${project.name}'s Styles`,
          why: `${by === "chat" ? "A chat" : "You"} picked ${clean(choice, 80)} for ${clean(axis, 40)} in a comparison`,
          at: stamp(),
          projectId: project.id,
          change: { brief: { styles } },
          evidence: [],
        },
      ];
      save(ownerId, record);
      return { projectId: project.id, name: project.name };
    },
    /** Applies a proposal, or its edited change; answers the Inbox and what Undo takes back. */
    async accept(
      ownerId: string,
      id: string,
      edited?: ProposalChange,
    ): Promise<Accepted<DreamItem>> {
      const { latest, title } = runtimeTransaction(options.dataDir, () => {
        const record = load(ownerId);
        const proposal = find(record, id);
        if (!current(ownerId, proposal)) throw failure("That proposal no longer applies.", 409);
        const undo = apply(ownerId, proposal, changeOf(proposal, edited));
        const latest = load(ownerId);
        rememberAccepted(latest, proposal, undo);
        save(ownerId, latest);
        return { latest, title: proposal.title };
      });
      await options.dream.dropDrafts(ownerId, keep(latest));
      return { ...read(ownerId), accepted: { id, title } };
    },
    dismiss: (ownerId: string, id: string, reason?: string) => dismiss(ownerId, [id], reason),
    /** Clear Inbox: dismisses every proposal. */
    clear: (ownerId: string, reason?: string) => dismiss(ownerId, "all", reason),
    /** Deletes a project: stops its open Dream work, and leaves its results, chats and notes without it. */
    removeProject,
    /**
     * Brings back a declined proposal, or takes back an accepted one while nothing has changed
     * what it did since.
     */
    async undo(ownerId: string, id: string) {
      const declined = undoable(load(ownerId)).find((entry) => entry.proposal.id === id);
      if (declined) {
        const { proposal, index, reason } = declined;
        const record = load(ownerId);
        record.proposals.splice(index, 0, proposal);
        record.declined = record.declined!.filter((entry) => entry.proposal.id !== id);
        record.snoozed = record.snoozed.filter((entry) => entry.key !== proposal.key);
        const said = record.reasons.findIndex(
          (entry) => entry.title === proposal.title && entry.reason === reason,
        );
        if (said >= 0) record.reasons.splice(said, 1);
        save(ownerId, record);
        return read(ownerId);
      }
      const accepted = load(ownerId).accepted.find((entry) => entry.id === id);
      if (!accepted) throw failure("There is nothing to undo.", 409);
      const { projectId, change, revision, adoption, chat } = accepted.undo;
      if (projectId && !change) {
        const project = projectOf(ownerId, projectId);
        if (!project || revisionOf(project) !== revision)
          throw failure("Undo can only remove a project unchanged since it was accepted.", 409);
        const attached = Object.entries(projects.chats(ownerId)).filter(
          ([, entry]) => entry.projectId === projectId,
        );
        if (attached.some(([id, entry]) => id !== chat?.id || entry.at !== chat.at))
          throw failure("Detach the project's chats before undoing it.", 409);
        await removeProject(ownerId, projectId);
      }
      runtimeTransaction(options.dataDir, () => {
        if (projectId && change) {
          if (projectOf(ownerId, projectId)?.previous?.change !== change)
            throw failure("A later change replaced it; undo that in the project first.", 409);
          projects.undo(ownerId, projectId);
        } else if (adoption) options.taste.unadopt(ownerId, adoption);
        const record = load(ownerId);
        record.accepted = record.accepted.filter((entry) => entry.id !== id);
        save(ownerId, record);
      });
      return read(ownerId);
    },
  };
}
export type InboxStore = ReturnType<typeof createInbox>;
