import type { AccountIdentity } from "../account-ownership.ts";
import { logger } from "../runtime/crash-log.ts";
import { tracked } from "../runtime/event-loop.ts";
/** A gallery record the idle work reads; the work's own fields are the caller's. */
export interface IdleItem {
  id?: string;
  url?: string;
  type?: string;
  status?: string;
  ownerId?: string;
  uploaded?: boolean;
}
/**
 * Whether work that reads pictures (captions, image search) takes the item: images, and uploaded
 * videos by their first frame (references.ts galleryStill), as they have no prompt to search by.
 */
export const pictured = (item: IdleItem) =>
  item.type === "image" || (item.type === "video" && Boolean(item.uploaded));
type IdleTick =
  | "off"
  | "busy"
  | "spaced"
  | "capped"
  | "failing"
  | "unavailable"
  | "none"
  | "done"
  | "yielded"
  | "failed";

/**
 * What a pass redoes: every item, items whose work is missing or from older rules, or only missing
 * ones. The work's `wanted` decides what each means for it.
 */
export type PassScope = "all" | "outdated" | "missing";
const passScopes: PassScope[] = ["all", "outdated", "missing"];
/** The pass an item is weighed for: its scope, and when it started (for `all`). */
interface PassTarget {
  scope: PassScope;
  startedAt: string;
  /** Omitted for a pass over all accounts, including passes saved before accounts could opt in. */
  ownerId?: string;
}
/** An administrator's pass, saved so a restart resumes or reports it. */
interface IdlePass extends PassTarget {
  state: "running" | "stopped" | "finished";
  endedAt?: string;
  done: number;
  failed: number;
}
/** The saved state: the pass and the idle trickle's count for the day. */
export interface IdleDocument {
  pass?: IdlePass;
  trickle?: { day: string; count: number };
}
interface IdleStatus {
  state: "ready" | "running" | "waiting" | "stopped" | "finished" | "unavailable";
  /** Whether a pass is under way (also while it waits or is unavailable). */
  active: boolean;
  /** Another pass is using the worker. */
  blocked?: boolean;
  /** Why the work can't run now; empty when it can. */
  reason: string;
  done: number;
  failed: number;
  remaining: number;
  total: number;
  /** The scope of the latest pass, which `remaining` counts. */
  scope: PassScope;
  /** Items each scope's pass would take now. */
  scopes: Record<PassScope, number>;
  /** The same counts by account when reading the all-account pass. */
  ownerScopes?: Record<string, Record<PassScope, number>>;
  /** Items a minute over the pass's recent ones, 0 until there are two. */
  perMinute: number;
  /** Seconds left at that rate, null while unknown. */
  etaSeconds: number | null;
  startedAt: string;
  endedAt: string;
}

/** Items in flight at once during a pass. */
export const passConcurrency = 2;
export const dailyItems = 500;
const spacingMs = 10_000;
const recheckMs = 5 * 60_000;
// Records made this long before the last whole walk are still read when the gallery changes.
const recentMs = 60 * 60_000;
const watchMs = 1_000;
// After this many failures in a row the model, not the item, is at fault: wait, then retry them.
const failureStreak = 3;
// The longest a walk over the gallery holds the event loop before giving other work a turn.
const turnMs = 10;
const backoffMs = 60_000;
const rateWindow = 20;
const priorityLimit = 64;

/** The items, giving the event loop a turn every `turnMs`: a large gallery takes a while to walk. */
async function* turns<Item>(items: Iterable<Item>) {
  let since = performance.now();
  for (const item of items) {
    yield item;
    if (performance.now() - since < turnMs) continue;
    await new Promise((resolve) => setImmediate(resolve));
    since = performance.now();
  }
}

/**
 * Text-model work on finished gallery records while Studio is idle (no live job but Dream's and no
 * text work), newest first. Outside a pass a trickle takes new items one at a
 * time, at most one every 10 s, with a daily limit unless disabled. A pass runs flat
 * out, `passConcurrency` at a time, until every item is done or it is stopped; `continuous` work
 * is always in a pass and keeps no saved state. Either yields the moment work appears: the calls
 * are aborted and those items are tried again later. Only for owners `allowed` to use the prompt
 * assistant. An item that fails is skipped until the next start.
 */
export function createIdleWork<Item extends IdleItem>(options: {
  /** For the log, such as "Gallery captions". */
  name: string;
  enabled(): boolean;
  /** Why the work is off, for status while `enabled()` is false. */
  off?: string;
  /** Why the work can't run now ("" when it can), such as a model that can't do it. */
  unavailable(): Promise<string>;
  idle(): boolean;
  allowed(ownerId: string): boolean;
  /**
   * Every gallery record newest first, or only those made from `since` (ms) and pending ones, or
   * those after the record `after` in that order. An owner narrows a personal pass.
   */
  items(since?: number, after?: Item, ownerId?: string): Iterable<Item>;
  /**
   * Counts saved gallery changes: after a walk that found nothing, a change walks only recent
   * records, and the whole gallery is walked again only after `recheckMs`.
   */
  changes?(): number;
  /** Changes to the rules that make an existing result outdated. */
  revision?(): string;
  /** Whether the work takes the record: one in the gallery, or also Dream's pool, with its file present. */
  visible(item: Item): boolean;
  /** Whether the item still needs the work; `all` and the pass's `target` during a pass. */
  wanted(item: Item, all: boolean, target?: PassTarget): boolean;
  /** Does the work for one item and saves it, unless `signal` aborted first; throws with the reason. */
  run(item: Item, signal: AbortSignal): Promise<void>;
  continuous?: boolean;
  dailyCap?: false;
  load?(): IdleDocument | null;
  persist?(document: IdleDocument): void;
  now?: () => number;
  log?: { info(message: string): void };
}) {
  const { now = Date.now, log = logger } = options;
  const key = (item: Item) => item.url || item.id || "";
  const day = (time: number) => new Date(time).toDateString();
  const stamp = () => new Date(now()).toISOString();
  const saved = options.load?.() || {};
  let pass = saved.pass;
  let trickle = saved.trickle || { day: "", count: 0 };
  const persist = () => options.persist?.({ ...(pass && { pass }), trickle });
  const failed = new Set<string>();
  const inflight = new Map<string, { controller: AbortController; pass?: IdlePass }>();
  const pending = new Set<Promise<unknown>>();
  let streak: string[] = [];
  let backoff = { until: -Infinity, reason: "" };
  let last = -Infinity;
  let finishes: number[] = [];
  let noted = "";
  const note = (reason: string) => {
    if (reason !== noted) log.info(`${options.name} skip: ${reason}`);
    noted = reason;
  };
  // The last whole walk that found nothing to do, so an idle tick doesn't read the whole gallery
  // again; `changes` is the gallery's count when a walk last found nothing.
  const cleared = { state: "", changes: undefined as number | undefined, at: -Infinity };
  let nothing = cleared;
  // Where whole walks resume: after the record before the last one taken, as the newer ones were
  // passed over, until the pass changes, a run steps aside or `recheckMs` passes (`at` is when a
  // walk last began at the top).
  const top = { state: "", at: -Infinity, after: undefined as Item | undefined };
  let resume = top;
  const priority = new Map<string, Item>();
  const running = () => options.continuous || pass?.state === "running";
  const activePass = () => (!options.continuous && pass?.state === "running" ? pass : undefined);
  const occupied = "Another catch-up pass is running.";
  const conflict = () => Object.assign(new Error(occupied), { status: 409 });

  const direct = new Set<string>();
  // Counts finished runs: a walk that one finished during may hold that item as it was before.
  let finished = 0;
  const defaultTarget: PassTarget = { scope: "outdated", startedAt: "" };
  /** Whether a record is open to the work before `wanted` weighs it. */
  const open = (item: Item, retry = false) =>
    item.status === "done" && (retry || !failed.has(key(item))) && !direct.has(key(item));
  const inScope = (item: Item, ownerId?: string) =>
    ownerId === undefined || (item.ownerId || "") === ownerId;
  /** Whether the item's owner may have the work done and the item shows in the gallery. */
  function shown() {
    const allowed = new Map<string, boolean>();
    return (item: Item) => {
      const owner = item.ownerId || "";
      if (!allowed.has(owner)) allowed.set(owner, options.allowed(owner));
      return allowed.get(owner)! && options.visible(item);
    };
  }
  async function* eligible(items: Iterable<Item>, passing?: PassTarget) {
    const visible = shown();
    for await (const item of turns(items))
      if (
        inScope(item, passing?.ownerId) &&
        open(item) &&
        options.wanted(item, !!passing, passing) &&
        visible(item)
      )
        yield item;
  }
  /** How many items each scope's pass would take, counted in one walk over the gallery. */
  // Status is asked for every few seconds while Settings shows it.
  const counted = new Map<
    string | undefined,
    {
      state: string;
      at: number;
      progress: Pick<IdleStatus, "scopes" | "remaining" | "ownerScopes">;
    }
  >();
  async function scopeCounts(ownerId: string | undefined, shownPass: IdlePass | undefined) {
    // Work done outside the gallery (an image's search vector) moves the pass and trickle counts.
    const state = `${options.changes?.()}|${options.revision?.()}|${shownPass?.state}|${shownPass?.startedAt}|${shownPass?.done}|${trickle.count}|${failed.size}|${direct.size}`;
    const last = counted.get(ownerId);
    if (options.changes && state === last?.state && now() - last.at <= recheckMs)
      return last.progress;
    const active = options.continuous || shownPass?.state === "running";
    const currentScope = shownPass?.scope || "outdated";
    const startedAt = options.continuous
      ? defaultTarget.startedAt
      : shownPass?.state === "running"
        ? shownPass.startedAt
        : stamp();
    const progress: Pick<IdleStatus, "scopes" | "remaining" | "ownerScopes"> = {
      scopes: { all: 0, outdated: 0, missing: 0 },
      remaining: 0,
      ...(ownerId === undefined && { ownerScopes: Object.create(null) }),
    };
    const visible = shown();
    for await (const item of turns(options.items(undefined, undefined, ownerId))) {
      if (!inScope(item, ownerId) || !open(item, !active)) continue;
      const wanted = passScopes.filter((scope) => options.wanted(item, true, { scope, startedAt }));
      if (!wanted.length || !visible(item)) continue;
      const owned =
        progress.ownerScopes &&
        (progress.ownerScopes[item.ownerId || ""] ??= { all: 0, outdated: 0, missing: 0 });
      for (const scope of wanted) {
        progress.scopes[scope] += 1;
        if (owned) owned[scope] += 1;
      }
      // A fresh pass retries failures. The current pass has already counted them.
      if (wanted.includes(currentScope) && !failed.has(key(item))) progress.remaining += 1;
    }
    counted.set(ownerId, { state, at: now(), progress });
    return progress;
  }

  /** Runs `tick` in the background; `settled` waits for every such run. */
  function spawn() {
    if (selecting) {
      wakeAfterSelection = true;
      return;
    }
    const run: Promise<unknown> = tracked(options.name, tick)
      .catch(() => undefined)
      .finally(() => pending.delete(run));
    pending.add(run);
  }

  let selecting = false;
  let wakeAfterSelection = false;
  async function tick(): Promise<IdleTick> {
    if (selecting) return "busy";
    selecting = true;
    const claim = await select().finally(() => {
      selecting = false;
      if (wakeAfterSelection) {
        wakeAfterSelection = false;
        spawn();
      }
    });
    if (typeof claim === "string") return claim;
    const { item, controller, all, pass: claimedPass } = claim;
    if (all && inflight.size < passConcurrency) spawn();
    const watch = setInterval(() => {
      if (!options.idle()) controller.abort();
    }, watchMs);
    watch.unref?.();
    const result = await runOne(item, controller, all, claimedPass).finally(() => {
      clearInterval(watch);
      inflight.delete(key(item));
      finished += 1;
    });
    // Keep a completion's turn if it yields to foreground work.
    if (result === "yielded") resume = top;
    else if (priority.get(key(item)) === item) priority.delete(key(item));
    if (all && running() && (result === "done" || result === "failed")) spawn();
    return result;
  }

  async function select(): Promise<
    IdleTick | { item: Item; controller: AbortController; all: boolean; pass?: IdlePass }
  > {
    if (!options.enabled()) return "off";
    const all = running();
    const current = activePass();
    const passing = all ? (current ?? defaultTarget) : undefined;
    const ownerId = passing?.ownerId;
    const samePass = () => running() === all && activePass() === current;
    if (inflight.size >= (all ? passConcurrency : 1)) return "busy";
    if (!options.idle()) return "busy";
    const time = now();
    if (time < backoff.until) return "failing";
    if (!all) {
      if (time - last < spacingMs) return "spaced";
      if (trickle.day !== day(time)) trickle = { day: day(time), count: 0 };
      if (options.dailyCap !== false && trickle.count >= dailyItems) return "capped";
    }
    const reason = await options.unavailable();
    if (reason) {
      note(reason);
      return "unavailable";
    }
    // Choosing and claiming happen together, so parallel ticks never take the same item.
    if (!options.idle() || !samePass()) return "busy";
    if (inflight.size >= (all ? passConcurrency : 1)) return "busy";
    let item: Item | null = null;
    const changes = options.changes?.();
    const revision = current?.scope === "outdated" ? options.revision?.() : "";
    const passState = JSON.stringify([all, ownerId, passing?.scope, passing?.startedAt, revision]);
    const state = `${passState}|${failed.size}|${direct.size}`;
    const whole = !options.changes || state !== nothing.state || now() - nothing.at > recheckMs;
    const recent = !whole && changes !== nothing.changes;
    const walk = whole || recent;
    const finishedBefore = finished;
    if (whole && (!options.changes || resume.state !== passState || now() - resume.at > recheckMs))
      resume = { state: passState, at: now(), after: undefined };
    let passed: Item | undefined;
    function* noting(items: Iterable<Item>) {
      for (const item of items) {
        yield item;
        passed = item;
      }
    }
    for await (const candidate of eligible(priority.values(), passing))
      if (!inflight.has(key(candidate))) {
        item = candidate;
        break;
      }
    const prioritised = Boolean(item);
    if (!item && walk)
      for await (const candidate of eligible(
        recent
          ? options.items(nothing.at - recentMs, undefined, ownerId)
          : noting(options.items(undefined, resume.after, ownerId)),
        passing,
      ))
        if (!inflight.has(key(candidate))) {
          item = candidate;
          break;
        }
    // The walk gave other work turns: what it checked first may have changed meanwhile.
    if (finished !== finishedBefore || !options.idle() || !samePass()) return "busy";
    if (inflight.size >= (all ? passConcurrency : 1)) return "busy";
    if (item && inflight.has(key(item))) return "busy";
    if (!item) {
      if (!inflight.size && walk) nothing = { state, changes, at: whole ? resume.at : nothing.at };
      if (current && !inflight.size) {
        pass = { ...current, state: "finished", endedAt: stamp() };
        persist();
      }
      return "none";
    }
    // More may wait beyond the recent records, so the next tick walks the whole gallery again.
    if (!prioritised && whole) {
      nothing = cleared;
      if (passed) resume = { ...resume, after: passed };
    }
    if (!all) last = time;
    const controller = new AbortController();
    inflight.set(key(item), { controller, pass: current });
    return { item, controller, all, pass: current };
  }

  async function runOne(
    item: Item,
    controller: AbortController,
    all: boolean,
    claimedPass?: IdlePass,
  ): Promise<IdleTick> {
    if (controller.signal.aborted) return "yielded";
    const ownPass = () => (activePass() === claimedPass ? claimedPass : undefined);
    try {
      await options.run(item, controller.signal);
      if (controller.signal.aborted) return "yielded";
      if (activePass() === claimedPass) streak = [];
      noted = "";
      const current = ownPass();
      if (current) {
        current.done += 1;
        finishes = [...finishes, now()].slice(-rateWindow);
      } else if (!all) trickle.count += 1;
      persist();
      return "done";
    } catch (error) {
      if (controller.signal.aborted) return "yielded";
      const reason = (error as Error).message;
      note(reason);
      // A missing file fails only its own item; it says nothing about the service.
      const missing = (error as { status?: number }).status === 404;
      const samePass = activePass() === claimedPass;
      if (!missing && samePass) streak.push(key(item));
      const current = ownPass();
      if (samePass && streak.length >= failureStreak) {
        // Not these items' fault: give them back and wait before trying again.
        for (const failure of streak) failed.delete(failure);
        resume = top;
        if (current) current.failed -= streak.length - 1;
        streak = [];
        backoff = { until: now() + backoffMs, reason };
        persist();
        return "failing";
      }
      failed.add(key(item));
      if (current) {
        current.failed += 1;
        persist();
      }
      return "failed";
    }
  }

  async function unavailable() {
    if (!options.enabled()) return options.off || "";
    const reason = await options.unavailable();
    if (reason) return reason;
    if (now() < backoff.until)
      return `${options.name} keeps failing (${backoff.reason}); retrying shortly.`;
    return "";
  }

  let timer: ReturnType<typeof setInterval> | undefined;
  return {
    tick,
    /** Give newly saved results the next scheduled turn before resuming the previous walk. */
    prioritiseRecent(items: Item[]) {
      for (const item of items) {
        priority.set(key(item), item);
        if (priority.size > priorityLimit) priority.delete(priority.keys().next().value!);
      }
      spawn();
    },
    /** Waits for every item started in the background (a pass's parallel and follow-on ones). */
    async settled() {
      while (pending.size) await Promise.allSettled([...pending]);
    },
    start() {
      timer ||= setInterval(
        () => void tracked(options.name, tick).catch(() => undefined),
        spacingMs / 2,
      );
      timer.unref();
    },
    stop() {
      clearInterval(timer);
      timer = undefined;
    },
    /**
     * Does the work for new results at once, without waiting for Studio to be idle or stepping
     * aside; one that fails is left to the idle work.
     */
    async completed(items: Item[]) {
      if (!options.enabled() || (await options.unavailable())) return;
      const wanted: Item[] = [];
      for await (const item of eligible(items)) wanted.push(item);
      for (const item of wanted) {
        if (inflight.has(key(item)) || direct.has(key(item))) continue;
        direct.add(key(item));
        await options
          .run(item, new AbortController().signal)
          .catch((error: Error) => note(error.message))
          .finally(() => {
            direct.delete(key(item));
            finished += 1;
          });
      }
    },
    /**
     * The items this work would do now, claimed for another caller's run (domain/enrich.ts) so its
     * own walks pass them by until `release`.
     */
    async take(items: Item[]) {
      const taken: Item[] = [];
      if (options.enabled() && !(await options.unavailable()))
        for await (const item of eligible(items))
          if (!inflight.has(key(item))) {
            direct.add(key(item));
            taken.push(item);
          }
      return {
        items: taken,
        release() {
          for (const item of taken) direct.delete(key(item));
          finished += 1;
        },
      };
    },
    /** Other work was admitted: items in progress step aside at once. */
    interrupt() {
      for (const { controller } of inflight.values()) controller.abort();
    },
    /** Work through every item the scope takes, flat out while idle, until done or stopped. */
    startPass(scope: PassScope, ownerId?: string) {
      const current = activePass();
      if (current && current.ownerId !== ownerId) throw conflict();
      if (!running()) {
        pass = { state: "running", scope, startedAt: stamp(), done: 0, failed: 0, ownerId };
        failed.clear();
        streak = [];
        counted.clear();
        resume = top;
        nothing = cleared;
        finishes = [];
        backoff = { until: -Infinity, reason: "" };
        persist();
      }
      spawn();
    },
    stopPass(ownerId?: string) {
      const current = activePass();
      if (!current) return;
      if (current.ownerId !== ownerId) throw conflict();
      pass = { ...current, state: "stopped", endedAt: stamp() };
      persist();
      for (const work of inflight.values()) if (work.pass === current) work.controller.abort();
    },
    async status(ownerId?: string): Promise<IdleStatus> {
      const unavailableReason = await unavailable();
      const shownPass = pass?.ownerId === ownerId ? pass : undefined;
      const active = Boolean(options.continuous || shownPass?.state === "running");
      const blocked = Boolean(running() && !active);
      const reason = unavailableReason || (blocked ? occupied : "");
      const counts = await scopeCounts(ownerId, shownPass);
      const scope = shownPass?.scope || "outdated";
      const done = shownPass?.done || 0;
      const failures = shownPass?.failed || 0;
      const span = finishes.length > 1 ? finishes.at(-1)! - finishes[0] : 0;
      const perMinute = active && span ? ((finishes.length - 1) * 60_000) / span : 0;
      const working = [...inflight.values()].some((work) => work.pass === shownPass);
      const state = reason
        ? "unavailable"
        : active
          ? options.idle() || working
            ? "running"
            : "waiting"
          : shownPass?.state || "ready";
      return {
        state,
        active,
        ...(blocked && { blocked }),
        reason,
        done,
        failed: failures,
        ...counts,
        total: done + failures + counts.remaining,
        scope,
        perMinute: Math.round(perMinute * 10) / 10,
        etaSeconds: perMinute ? Math.round((counts.remaining / perMinute) * 60) : null,
        startedAt: shownPass?.startedAt || "",
        endedAt: shownPass?.endedAt || "",
      };
    },
  };
}

interface Request {
  body?: Record<string, unknown>;
  query?: Record<string, unknown>;
  studioAccount?: AccountIdentity;
}
interface Response {
  status(code: number): Response;
  json(value: unknown): unknown;
}
type Handler = (req: Request, res: Response) => unknown;

/**
 * An administrator's pass in Settings › Studio, such as Gallery Captions at
 * `/api/gallery/captions`: its status there, and `/start` (with a `scope`, Out of Date when none)
 * and `/stop`. In account mode `owner` selects a user ID or `me`. The dedicated personal route
 * always uses the authenticated account.
 */
export function registerIdlePassRoutes(
  app: {
    get(path: string, handler: Handler): unknown;
    post(path: string, handler: Handler): unknown;
  },
  route: string,
  {
    work,
    requireAdmin,
    owner,
    accounts,
  }: {
    work: Pick<ReturnType<typeof createIdleWork>, "status" | "startPass" | "stopPass">;
    requireAdmin(req: Request, res: Response): boolean;
    owner?(req: Request): string;
    accounts?: { own(req: Request): string; has(id: string): boolean };
  },
) {
  function passOwner(req: Request, res: Response) {
    if (owner) return owner(req);
    const selected = req.query?.owner;
    if (selected === undefined) return undefined;
    if (selected === "me" && accounts) return accounts.own(req);
    if (typeof selected === "string" && accounts?.has(selected)) return selected;
    res.status(400).json({ error: "Choose an account for this catch-up pass." });
    return null;
  }
  app.get(route, async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const ownerId = passOwner(req, res);
    if (ownerId !== null) res.json(await work.status(ownerId));
  });
  app.post(`${route}/start`, async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const scope = (req.body?.scope ?? "outdated") as PassScope;
    if (!passScopes.includes(scope))
      return res.status(400).json({ error: `Choose a scope: ${passScopes.join(", ")}.` });
    const ownerId = passOwner(req, res);
    if (ownerId === null) return;
    work.startPass(scope, ownerId);
    res.json(await work.status(ownerId));
  });
  app.post(`${route}/stop`, async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const ownerId = passOwner(req, res);
    if (ownerId === null) return;
    work.stopPass(ownerId);
    res.json(await work.status(ownerId));
  });
}
