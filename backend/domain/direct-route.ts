import type { ServerResponse } from "node:http";

import type { DomainResponse, GenerationAccount } from "./admission.ts";

/** An error a route answers with `status` (routeErrors in route-access.js) and its message. */
export const failure = (message: string, status = 400) =>
  Object.assign(new Error(message), { status });

export function disconnectSignal(response: Pick<ServerResponse, "once" | "writableFinished">) {
  const controller = new AbortController();
  response.once("close", () => {
    if (!response.writableFinished) controller.abort();
  });
  return controller.signal;
}

/** The signed-in account a route answers, as multi-user-auth.js finds it; none in single-user mode. */
export type RouteAccount = GenerationAccount | null | undefined;
/** What a route reads of its request: Express's request has these, and MCP passes them in process. */
interface RouteInput {
  params: Record<string, string>;
  query: Record<string, unknown>;
  body?: any;
  fromMcp?: boolean;
  /** Ends work the caller no longer waits for, where a route sets it up (the assistant's). */
  stop?: AbortSignal;
}
/** A route's answer: JSON, or a file's bytes with any headers of its own. */
type RouteAnswer =
  | (DomainResponse & { headers?: Record<string, string>; onJsonSent?: (syncMs: number) => void })
  | { status: number; content: Buffer; mime: string; headers?: Record<string, string> };
export type RouteRun = (
  account: RouteAccount,
  input: RouteInput,
) => RouteAnswer | Promise<RouteAnswer>;
interface Request extends RouteInput {
  studioAccount?: RouteAccount;
}
interface Response extends Pick<ServerResponse, "once" | "writableFinished"> {
  set(headers: Record<string, string>): unknown;
  status(code: number): {
    json(value: unknown): unknown;
    type(mime: string): { send(value: Buffer): unknown };
  };
}
type Register = (path: string, handler: (req: Request, res: Response) => unknown) => unknown;
interface DirectRoute {
  method: string;
  pattern: RegExp;
  names: string[];
  run: RouteRun;
}

const tables = new WeakMap<object, DirectRoute[]>();

/**
 * A route the HTTP API and MCP share: `run(account, { params, query, body })` answers it, the HTTP
 * handler only sends that answer, and MCP calls `run` in process (mcp/studio-requests.js) after the
 * same access checks the request would have met.
 */
export function directRoute(
  app: object,
  method: string,
  path: string,
  run: RouteRun,
  { stopOnDisconnect = false } = {},
) {
  const names: string[] = [];
  const pattern = new RegExp(
    `^${path.replace(/:(\w+)/g, (_, name: string) => (names.push(name), "([^/]+)"))}$`,
  );
  const table = tables.get(app) || [];
  tables.set(app, table);
  table.push({ method, pattern, names, run });
  (app as Record<string, Register | undefined>)[method.toLowerCase()]?.(path, async (req, res) => {
    const stop = stopOnDisconnect ? disconnectSignal(res) : undefined;
    const answer = await run(
      req.studioAccount,
      stop ? { params: req.params, query: req.query, body: req.body, stop } : req,
    );
    if (stop?.aborted) return;
    if (answer.headers) res.set(answer.headers);
    if ("content" in answer)
      return res.status(answer.status).type(answer.mime).send(answer.content);
    const response = res.status(answer.status);
    if (!answer.onJsonSent) return response.json(answer.payload);
    const started = performance.now();
    const sent = response.json(answer.payload);
    answer.onJsonSent(performance.now() - started);
    return sent;
  });
}

/** The shared route `method` and `path` reach on `app`, with its decoded parameters. */
export function findDirectRoute(app: object, method: string, path: string) {
  for (const route of tables.get(app) || []) {
    const match = route.method === method && route.pattern.exec(path);
    if (match)
      return {
        run: route.run,
        params: Object.fromEntries(
          route.names.map((name, index) => [name, decodeURIComponent(match[index + 1])]),
        ),
      };
  }
  return null;
}
