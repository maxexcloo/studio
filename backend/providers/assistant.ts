type ChatMessage = {
  content?: string;
  reasoning_content?: string;
};
type ChatEvent = {
  choices?: { delta?: ChatMessage; finish_reason?: string | null; message?: ChatMessage }[];
  error?: { message?: string };
  model?: string;
  usage?: Record<string, unknown>;
};

const gatewayKeys = [
  "STUDIO_ASSISTANT_URL",
  "STUDIO_ASSISTANT_KEY",
  "STUDIO_ASSISTANT_CLOUD_MODEL",
];
/** An assistant failure with a short reason for logs and callers ("HTTP 401", "timeout"); never prompt text. */
export class AssistantError extends Error {
  readonly reason: string;
  readonly status: number;

  constructor(reason: string, { status = 502, cause }: { status?: number; cause?: unknown } = {}) {
    super(reason, cause ? { cause } : undefined);
    this.name = "AssistantError";
    this.reason = reason;
    this.status = status;
  }
}

/**
 * The gateway endpoint, key and cloud model (STUDIO_ASSISTANT_CLOUD_MODEL, such as `cloud/deepseek-flash`), or
 * null when unset; a partial setting fails by name.
 */
export function gatewaySettings(environment = process.env) {
  const values = Object.fromEntries(
    gatewayKeys.map((key) => [key, String(environment[key] || "").trim()]),
  );
  if (gatewayKeys.every((key) => !values[key])) return null;
  const missing = gatewayKeys.filter((key) => !values[key]);
  if (missing.length)
    throw new Error(
      `Prompt writing needs ${missing.join(", ")}; set all three of ${gatewayKeys.join(", ")} or none.`,
    );
  return {
    ...gatewayAddress(values.STUDIO_ASSISTANT_URL, "STUDIO_ASSISTANT_URL"),
    key: values.STUDIO_ASSISTANT_KEY,
    cloud: values.STUDIO_ASSISTANT_CLOUD_MODEL,
    uncensoredCloud: environment.STUDIO_ASSISTANT_UNCENSORED_CLOUD_MODEL?.trim(),
  };
}

/** Both text consumers accept a gateway root, /v1 base or full completion endpoint. */
function gatewayAddress(value: string, setting: string) {
  let url;
  try {
    url = new URL(value);
  } catch {
    url = null;
  }
  if (
    !url ||
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error(
      `${setting} must be an absolute HTTP(S) URL without credentials, query or fragment.`,
    );
  const base = url.href.replace(/\/+$/, "");
  const endpoint = base.endsWith("/chat/completions")
    ? base
    : base.endsWith("/v1")
      ? `${base}/chat/completions`
      : `${base}/v1/chat/completions`;
  const root = endpoint.replace(/\/(?:v1\/)?chat\/completions$/, "");
  return { endpoint, root };
}

/**
 * A reply without its reasoning: every `<think>…</think>` block, an unclosed `<think>` to the end,
 * and anything before an orphan `</think>` (templates that open the block themselves).
 */
export function stripThinking(text: unknown) {
  let body = String(text || "").replace(/<think>[\s\S]*?<\/think>/gi, "");
  const orphan = body.search(/<\/think>/i);
  if (orphan >= 0) body = body.slice(orphan + "</think>".length);
  body = body.replace(/<think>[\s\S]*$/i, "");
  return body.trim();
}

/** The reasoning in a reply: its `<think>` blocks (an orphan `</think>` closes one opened by the template). */
export function replyThinking(text: unknown) {
  const body = String(text || "");
  const orphan = body.search(/<\/think>/i);
  const parts = [];
  if (orphan >= 0 && !/<think>/i.test(body.slice(0, orphan))) parts.push(body.slice(0, orphan));
  for (const match of body.matchAll(/<think>([\s\S]*?)(?:<\/think>|$)/gi)) parts.push(match[1]);
  return parts
    .map((part) => part.trim())
    .filter(Boolean)
    .join("\n\n");
}

/**
 * Strips `<think>` blocks from a stream as it arrives, holding back only what could still be the
 * start of a tag. push() returns the text safe to show; flush() returns what is left at the end.
 * `onThinking` hears the reasoning inside the blocks as it arrives.
 */
export function createThinkFilter(onThinking: (text: string) => void = () => {}) {
  const open = "<think>";
  const close = "</think>";
  let pending = "";
  let thinking = false;
  let started = false;
  const partial = (text: string, tag: string) => {
    const lower = text.toLowerCase();
    for (let size = Math.min(tag.length - 1, text.length); size > 0; size -= 1)
      if (tag.startsWith(lower.slice(-size))) return size;
    return 0;
  };
  const visible = (text: string) => {
    if (started) return text;
    const trimmed = text.replace(/^\s+/, "");
    if (trimmed) started = true;
    return trimmed;
  };
  return {
    push(chunk: string) {
      pending += String(chunk || "");
      let out = "";
      for (;;) {
        const lower = pending.toLowerCase();
        if (thinking) {
          const end = lower.indexOf(close);
          if (end < 0) {
            const keep = partial(pending, close);
            if (pending.length > keep) onThinking(pending.slice(0, pending.length - keep));
            pending = pending.slice(pending.length - keep);
            break;
          }
          if (end) onThinking(pending.slice(0, end));
          pending = pending.slice(end + close.length);
          thinking = false;
          continue;
        }
        const start = lower.indexOf(open);
        if (start >= 0) {
          out += pending.slice(0, start);
          pending = pending.slice(start + open.length);
          thinking = true;
          continue;
        }
        const keep = partial(pending, open);
        out += pending.slice(0, pending.length - keep);
        pending = pending.slice(pending.length - keep);
        break;
      }
      return visible(out);
    },
    flush() {
      const rest = thinking ? "" : pending;
      pending = "";
      return visible(rest);
    },
  };
}

/** Each JSON event of a server-sent event stream, until `data: [DONE]`. Comments and blank lines are skipped. */
export async function* readServerSentEvents(
  body: AsyncIterable<Uint8Array | string>,
): AsyncGenerator<ChatEvent> {
  const decoder = new TextDecoder();
  let buffer = "";
  let data: string[] = [];
  const dispatch = function* () {
    if (!data.length) return false;
    const payload = data.join("\n");
    data = [];
    if (payload.trim() === "[DONE]") return true;
    try {
      yield JSON.parse(payload);
    } catch {
      /* A malformed event is skipped, as browsers do. */
    }
    return false;
  };
  for await (const chunk of body) {
    buffer += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
    let index;
    while ((index = buffer.search(/\r?\n/)) >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + (buffer[index] === "\r" ? 2 : 1));
      if (line === "") {
        if (yield* dispatch()) return;
        continue;
      }
      if (line.startsWith(":")) continue;
      const match = /^data:\s?(.*)$/.exec(line);
      if (match) data.push(match[1]);
    }
  }
  buffer += decoder.decode();
  if (buffer.startsWith("data:")) data.push(buffer.replace(/^data:\s?/, ""));
  yield* dispatch();
}
