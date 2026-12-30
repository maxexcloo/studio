// What each reply shows, gathered from the whole thread in one pass.
import type { ChatMessage, ChatVersions } from "../../../api/types.gen.ts";
import { NON_GENERATION, toolOutcome } from "../answers/tools.ts";

/** What a reply shows beside its own words; what its turn adds up to is on the message that ends it. */
export type ReplyView = {
  /** Its calls' results and who wrote their prompts, by call. */
  results: Map<string, string>;
  writers: Map<string, string[]>;
  /** The turn's newest plan call, where it is this message's. */
  plan?: string;
  /** The call that shows the chat's media for runs whose results weren't kept, where it is this message's. */
  lost?: string;
  /** Whether it is its turn's last message. */
  ends: boolean;
  /** The turn's words, the models that wrote it, its versions, and the jobs its calls queued. */
  text: string;
  models: string[];
  versions?: ChatVersions;
  jobs: number[];
};

const none: never[] = [];
const sameList = <T>(a: T[] = none, b: T[] = none) =>
  a === b || (a.length === b.length && a.every((x, i) => x === b[i]));
const sameMap = <T>(a: Map<string, T>, b: Map<string, T>, same: (a: T, b: T) => boolean) =>
  a.size === b.size && [...a].every(([key, value]) => b.has(key) && same(value, b.get(key)!));

/** Whether a reply shows the same, so a message elsewhere in the thread draws nothing of it again. */
export const sameView = (a: ReplyView | undefined, b: ReplyView | undefined) =>
  a === b ||
  (!!a &&
    !!b &&
    a.ends === b.ends &&
    a.text === b.text &&
    a.plan === b.plan &&
    a.lost === b.lost &&
    a.versions?.index === b.versions?.index &&
    a.versions?.count === b.versions?.count &&
    sameList(a.versions?.ids ?? none, b.versions?.ids ?? none) &&
    sameList(a.models, b.models) &&
    sameList(a.jobs, b.jobs) &&
    sameMap(a.results, b.results, (x, y) => x === y) &&
    sameMap(a.writers, b.writers, sameList));

type Turn = {
  end: number;
  parts: string[];
  models: string[];
  results: string[];
  audio: boolean;
  plan?: { message: number; call: string };
};

/** A thread's replies by message ID, the turns that asked for audio, and the results of what makes something. */
export function replyViews(messages: ChatMessage[]) {
  const views = new Map<number, ReplyView>();
  const turns = new Map<string, Turn>();
  // Calls that list work already queued, which their turn didn't make.
  const lists = new Set<string>();
  // The model numbers calls in each message, so a result is found by the message that asked for it.
  let asker: ReplyView | undefined;
  let versions: ChatVersions | undefined;
  for (const m of messages) {
    let turn = turns.get(m.turn);
    if (!turn)
      turns.set(m.turn, (turn = { audio: false, end: m.id, models: [], parts: [], results: [] }));
    turn.end = m.id;
    if (m.role === "user") versions = undefined;
    else if (m.role === "assistant") {
      versions ??= m.versions;
      asker = {
        ends: false,
        jobs: none,
        models: none,
        results: new Map(),
        text: "",
        versions,
        writers: new Map(),
      };
      views.set(m.id, asker);
      if (m.stats?.model) turn.models.push(m.stats.model);
      if (m.content) turn.parts.push(m.content);
      for (const call of m.tool_calls ?? []) {
        const { arguments: asked, name } = call.function;
        if (NON_GENERATION.has(name)) lists.add(call.id);
        // A turn shows only its newest plan, ticked as far as the reply got.
        if (name === "plan") turn.plan = { call: call.id, message: m.id };
        if (asked?.includes('"audio"')) turn.audio = true;
      }
    } else if (m.role === "tool" && m.tool_call_id) {
      asker?.results.set(m.tool_call_id, m.content ?? "");
      if (m.writers) asker?.writers.set(m.tool_call_id, m.writers);
      if (m.content && !lists.has(m.tool_call_id)) turn.results.push(m.content);
    }
  }
  const audio = new Set<string>();
  const made: string[] = [];
  for (const [id, turn] of turns) {
    if (turn.audio) audio.add(id);
    made.push(...turn.results);
    if (turn.plan) views.get(turn.plan.message)!.plan = turn.plan.call;
    const end = views.get(turn.end);
    if (!end) continue;
    end.ends = true;
    end.text = turn.parts.join("\n\n");
    end.models = turn.models;
    end.jobs = turn.results.flatMap((result) => toolOutcome(result).jobs);
  }
  // The first generate call whose result has neither jobs nor an error is lost.
  for (const m of messages) {
    const lost = m.tool_calls?.find((call) => {
      if (call.function.name !== "generate") return false;
      const result = views.get(m.id)?.results.get(call.id);
      // Most say so without being read whole.
      if (result === undefined || result.includes('"jobs":[{') || result.includes('"error":'))
        return false;
      const outcome = toolOutcome(result);
      return !outcome.error && !outcome.jobs.length;
    });
    if (!lost) continue;
    views.get(m.id)!.lost = lost.id;
    break;
  }
  return { audio, made, views };
}
