// Test fixture: runs a change as a screen does, and gives what it asked of Studio.
import { createRoot, flush } from "solid-js";
import { vi } from "vitest";

import { within } from "./within.fixture";

type Change<V> = { mutate: (vars: V) => Promise<unknown> };

/** One request: its method and address, then its body where it has one. */
export type Sent = [request: string, body?: unknown];

/** Answers every request in turn with `answers`, then with nothing to say, listing them as they come. */
export function answering(...answers: unknown[]) {
  const requests: Sent[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const request = `${init.method} ${url}`;
    requests.push(typeof init.body === "string" ? [request, JSON.parse(init.body)] : [request]);
    const answer = answers.shift();
    if (answer instanceof Response) return answer;
    return answer === undefined ? new Response(null, { status: 204 }) : Response.json(answer);
  });
  return requests;
}

/** The requests a hook's change sends, each answered in turn. */
export async function sent<V>(use: () => Change<V>, vars: V, ...answers: unknown[]) {
  const requests = answering(...answers);
  const { change, dispose } = createRoot((dispose) => ({ change: within(use), dispose }));
  flush();
  try {
    await change.mutate(vars);
  } finally {
    dispose();
  }
  return requests;
}

/** What a hook that reads asks for once shown, answered in turn, and the data it then holds. */
export async function read<T>(use: () => { data: T }, ...answers: unknown[]) {
  const requests = answering(...answers);
  const { query, dispose } = createRoot((dispose) => ({ query: within(use), dispose }));
  try {
    const data = await vi.waitFor(() => {
      flush();
      const data = query.data;
      if (data === undefined) throw new Error("Nothing read yet");
      return data;
    });
    return { data, requests };
  } finally {
    dispose();
  }
}
