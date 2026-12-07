// A typed fetch client over the generated contract. Route keys are "METHOD /path" strings,
// so a call names its route exactly as types.gen.ts does and nothing is generated at runtime.
import type { StudioProblem, StudioRoute, StudioRoutes } from "./types.gen.ts";

type Spec<R extends StudioRoute> = StudioRoutes[R];
type Empty<T> = [T] extends [Record<string, never>] ? true : false;

/** Routes answered with JSON or bytes; redirects, pages and the event stream are excluded. */
export type FetchRoute = {
  [R in StudioRoute]: Spec<R>["transport"] extends "json" | "binary" ? R : never;
}[StudioRoute];

type Params<R extends StudioRoute> =
  Empty<Spec<R>["params"]> extends true ? { params?: undefined } : { params: Spec<R>["params"] };
type Body<R extends StudioRoute> = [Spec<R>["request"]] extends [void]
  ? { body?: undefined }
  : { body: Spec<R>["request"] };

export type RequestOptions<R extends StudioRoute> = Params<R> &
  Body<R> & {
    headers?: Spec<R>["headers"];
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

/** A failed Studio request. Status 0 means the network failed before a response arrived. */
export class StudioError extends Error {
  readonly route: StudioRoute;
  readonly status: number;

  constructor(route: StudioRoute, status: number, message: string) {
    super(message);
    this.name = "StudioError";
    this.route = route;
    this.status = status;
  }
}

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

async function failure(route: StudioRoute, response: Response) {
  const problem = (await response.json().catch(() => null)) as StudioProblem | null;
  return new StudioError(route, response.status, problem?.error ?? response.statusText);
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
    const { body, headers, params, query, signal } = (options ?? {}) as RequestOptions<R>;
    const { method } = split(route);
    const init: RequestInit = { headers: { ...headers }, method, ...(signal ? { signal } : {}) };
    // Uploads send their form as is, so fetch sets the multipart boundary.
    if (body instanceof FormData) init.body = body;
    else if (body !== undefined) {
      init.body = JSON.stringify(body);
      init.headers = { ...headers, "Content-Type": "application/json" };
    }
    let response: Response;
    try {
      response = await fetcher(
        address(route, params as Record<string, string>, query as Query),
        init,
      );
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new StudioError(route, 0, error instanceof Error ? error.message : String(error));
    }
    if (!response.ok) throw await failure(route, response);
    if (response.status === 204) return undefined as Spec<R>["response"];
    const json = response.headers.get("Content-Type")?.startsWith("application/json");
    return json ? response.json() : response.blob();
  }

  return { request, url };
}

export type StudioClient = ReturnType<typeof createClient>;

// Reads the global at call time, so tests can stub fetch.
export const studioFetch: typeof fetch = (input, init) => fetch(input, init);

// Studio serves the app, so requests go to the page's origin with its session cookie.
export const api = createClient(studioFetch);
