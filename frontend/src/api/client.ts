// A typed fetch client over the generated contract. Route keys are "METHOD /path" strings,
// so a call names its route exactly as types.gen.ts does and nothing is generated at runtime.
import type { StudioProblem, StudioRoute, StudioRoutes } from "./types.gen.ts";

type Spec<R extends StudioRoute> = StudioRoutes[R];
type Empty<T> = [T] extends [Record<string, never>] ? true : false;

/** Routes answered with JSON or bytes; redirects, pages and the event stream are excluded. */
type FetchRoute = {
  [R in StudioRoute]: Spec<R>["transport"] extends "json" | "binary" ? R : never;
}[StudioRoute];

type Params<R extends StudioRoute> =
  Empty<Spec<R>["params"]> extends true ? { params?: undefined } : { params: Spec<R>["params"] };
type Body<R extends StudioRoute> = [Spec<R>["request"]] extends [void]
  ? { body?: undefined }
  : { body: Spec<R>["request"] };

type RequestOptions<R extends StudioRoute> = Params<R> &
  Body<R> & {
    headers?: Spec<R>["headers"];
    /** Sent whole though the page leaves meanwhile, which otherwise drops it. The body is at most 64 KB. */
    keepalive?: boolean;
    query?: Spec<R>["query"];
    signal?: AbortSignal;
  };

type UrlOptions<R extends StudioRoute> = Params<R> & { query?: Spec<R>["query"] };
type UrlArgs<R extends StudioRoute> =
  Empty<Spec<R>["params"]> extends true ? [options?: UrlOptions<R>] : [options: UrlOptions<R>];

/** Options are optional only when the route takes no path parameters and no body. */
type Args<R extends StudioRoute> =
  Empty<Spec<R>["params"]> extends true
    ? [Spec<R>["request"]] extends [void]
      ? [options?: RequestOptions<R>]
      : [options: RequestOptions<R>]
    : [options: RequestOptions<R>];

/**
 * A failed Studio request. Status 0 means the network failed before a response arrived; `field`
 * names the request field it refused, when it says.
 */
export class StudioError extends Error {
  readonly route: StudioRoute;
  readonly status: number;
  readonly field?: string;

  constructor(route: StudioRoute, status: number, message: string, field?: string) {
    super(message);
    this.name = "StudioError";
    this.route = route;
    this.status = status;
    this.field = field;
  }
}

/** A request a sign-in proxy in front of Studio answered with its login page, as its session has ended. */
export class ProxySignedOut extends StudioError {
  constructor(route: StudioRoute) {
    super(route, 401, "Your sign-in has ended. Reload Studio to sign in again.");
  }
}

/**
 * Whether a proxy answered instead of Studio, which redirects no request the app makes. Followed, its
 * redirect leads to another origin and fails as a lost connection does, so requests don't follow any.
 */
export const fromProxy = (response: Response) => response.type === "opaqueredirect";

type Query = Record<string, string | string[] | undefined>;

function path(template: string, params: Record<string, string> = {}) {
  return template.replace(/\{(\w+)(\.\.\.)?\}/g, (_, name: string, rest?: string) => {
    const value = params[name];
    if (value === undefined) throw new TypeError(`Missing path parameter ${name}`);
    return rest ? value.split("/").map(encodeURIComponent).join("/") : encodeURIComponent(value);
  });
}

function search(query: Query = {}) {
  const values = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    for (const item of [value ?? []].flat()) values.append(name, item);
  }
  const text = values.toString();
  return text ? `?${text}` : "";
}

function split(route: StudioRoute) {
  const space = route.indexOf(" ");
  return { method: route.slice(0, space), template: route.slice(space + 1) };
}

/** Answers a gateway gives while Studio restarts for a deploy. */
export const restarting = new Set([502, 503, 504]);
/** Methods safe to send again; Studio's writes by POST and PATCH carry no idempotency key. */
const repeatable = new Set(["DELETE", "GET", "HEAD", "PUT"]);
/** How long a request keeps retrying through a restart. */
export const retryWindow = 20_000;
/** A restart answer from the gateway, not Studio, whose own (a plugin's 502 when its upstream fails) are final. */
const fromGateway = (response: Response) =>
  restarting.has(response.status) &&
  (response.headers.has("Retry-After") || !response.headers.get("Content-Type")?.includes("json"));
/** A 503 given before Studio handled the request, which a write may send again. */
const unhandled = (response: Response) => response.status === 503 && fromGateway(response);
/** What a request that got no answer says, in place of the browser's own text. */
export const unreachable = "Can't reach Studio. Try again in a moment.";
/** What an upload its sender stopped says. */
export const uploadStopped = "Upload stopped.";
const offline = "You're offline.";

const isOffline = () => typeof navigator !== "undefined" && navigator.onLine === false;

async function failure(route: StudioRoute, response: Response) {
  const problem = (await response.json().catch(() => null)) as StudioProblem | null;
  const message =
    problem?.error ??
    (restarting.has(response.status)
      ? "Studio is restarting. Try again in a moment."
      : response.statusText || `Request failed (${response.status}).`);
  return new StudioError(route, response.status, message, problem?.field);
}

/** Waits `ms`, ending early (and clearing the timer) when `signal` aborts. */
function pause(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

export function createClient(fetcher: typeof fetch) {
  function address(route: StudioRoute, params?: Record<string, string>, query?: Query) {
    return path(split(route).template, params) + search(query);
  }

  /** The URL of a route, such as a media file for an image source. */
  function url<R extends StudioRoute>(route: R, ...[options]: UrlArgs<R>) {
    const { params, query } = (options ?? {}) as UrlOptions<R>;
    return address(route, params as Record<string, string>, query as Query);
  }

  async function request<R extends FetchRoute>(
    route: R,
    ...[options]: Args<R>
  ): Promise<Spec<R>["response"]> {
    const { body, headers, keepalive, params, query, signal } = (options ??
      {}) as RequestOptions<R>;
    const { method } = split(route);
    const init: RequestInit = {
      headers: { ...headers },
      method,
      redirect: "manual",
      ...(keepalive ? { keepalive } : {}),
      ...(signal ? { signal } : {}),
    };
    // Uploads send their form or file as is, so fetch sets the multipart boundary or the file's type.
    if (body instanceof FormData || body instanceof Blob) init.body = body;
    else if (body !== undefined) {
      init.body = JSON.stringify(body);
      init.headers = { ...headers, "Content-Type": "application/json" };
    }
    const target = address(route, params as Record<string, string>, query as Query);
    const started = Date.now();
    // A repeatable request rides out a restart, waiting longer between tries up to the window.
    for (let attempt = 0; ; attempt++) {
      // Offline, no retry can succeed, so the request fails at once.
      if (isOffline()) throw new StudioError(route, 0, offline);
      const wait = Math.min(500 * 2 ** attempt, 4000);
      const waiting = Date.now() - started + wait <= retryWindow;
      const retry = waiting && repeatable.has(method);
      let response: Response;
      try {
        response = await fetcher(target, init);
        // A body cut off mid-read fails as one that never arrived.
        if (response.ok) return await read<R>(response);
      } catch (error) {
        if (signal?.aborted) throw error;
        if (retry) {
          await pause(wait, signal);
          continue;
        }
        throw new StudioError(route, 0, unreachable);
      }
      if (fromProxy(response)) throw new ProxySignedOut(route);
      if (retry ? fromGateway(response) : waiting && unhandled(response)) {
        void response.body?.cancel();
        await pause(wait, signal);
        continue;
      }
      throw await failure(route, response);
    }
  }

  return { request, url };
}

async function read<R extends FetchRoute>(response: Response): Promise<Spec<R>["response"]> {
  if (response.status === 204) return undefined as Spec<R>["response"];
  const json = response.headers.get("Content-Type")?.startsWith("application/json");
  return json ? response.json() : response.blob();
}

/**
 * Sends a form or file to `target`, the route's address, reporting the percentage sent, which
 * fetch can't.
 */
export function upload<R extends FetchRoute>(
  route: R,
  target: string,
  body: FormData | Blob,
  onProgress: (pct: number) => void,
  signal?: AbortSignal,
) {
  return new Promise<Spec<R>["response"]>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(split(route).method, target);
    const account = pageAccount();
    if (account) xhr.setRequestHeader(ACCOUNT, account);
    xhr.responseType = "json";
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = async () => {
      await heed(xhr.status, async () => xhr.response);
      if (xhr.status < 300) resolve(xhr.response as Spec<R>["response"]);
      else
        reject(
          new StudioError(
            route,
            xhr.status,
            (xhr.response as StudioProblem | null)?.error ?? `Upload failed (${xhr.status}).`,
          ),
        );
    };
    xhr.onerror = () => reject(new StudioError(route, 0, unreachable));
    xhr.onabort = () => reject(new StudioError(route, 0, uploadStopped));
    signal?.addEventListener("abort", () => xhr.abort(), { once: true });
    xhr.send(body);
  });
}

let pageAccount = () => "";
let becomeOther = (_account: number) => {};
/**
 * Sets whose page this is, empty until known, and what a refusal as another's does, which reloads it.
 * A browser's tabs share one session, so a tab left open while another signs in as someone else would
 * save its text as them; Studio refuses every request that names an account other than the one signed in.
 */
export function servePage(account: () => string, other: (account: number) => void) {
  pageAccount = account;
  becomeOther = other;
}
const ACCOUNT = "Studio-Account";
/**
 * Hands the page over where Studio refused it as another account's. Its request is never answered: the
 * page is about to reload, and a failure would tell the person, or be rolled back.
 */
async function heed(status: number, problem: () => Promise<unknown>) {
  if (status !== 409) return;
  const { account, code } = ((await problem()) ?? {}) as Partial<StudioProblem>;
  if (code !== "other-account" || !account) return;
  becomeOther(account);
  await new Promise(() => {});
}

/** Every request to Studio's API but `upload` and `studioEvents` goes through here (`rules.test.ts`). */
export const studioFetch: typeof fetch = async (input, init) => {
  const account = pageAccount();
  const headers = account ? { ...init?.headers, [ACCOUNT]: account } : init?.headers;
  // Reads the global at call time, so tests can stub fetch.
  const response = await fetch(input, { ...init, headers });
  await heed(response.status, () =>
    response
      .clone()
      .json()
      .catch(() => null),
  );
  return response;
};
const STREAM_ACCOUNT = `&${ACCOUNT.toLowerCase()}=`;
/** An event stream, which can set no headers, so its address, resent as it reconnects, names the account. */
export function studioEvents(url: string) {
  const account = pageAccount();
  return new EventSource(account ? url + STREAM_ACCOUNT + account : url);
}
/** Whether a stream opened before the page's account was known, so its address names none. */
export const openedUnnamed = (stream: EventSource) =>
  !!pageAccount() && !stream.url.includes(STREAM_ACCOUNT);

// Studio serves the app, so requests go to the page's origin with its session cookie.
export const api = createClient(studioFetch);
