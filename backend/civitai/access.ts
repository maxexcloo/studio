import { isCivitaiDomain, isCivitaiHost } from "../../shared/civitai.ts";

type Request = (input: string | URL, init?: RequestInit) => Promise<Response>;
type FetchOptions = { transport?: Request; token?: string; media?: boolean };
type JsonOptions = { request?: Request; limit?: number };
type GenerationQuery = {
  queryKey?: [string[], { input?: { id?: number } }?];
  state?: { data?: unknown };
};
type QueryState = { queries?: GenerationQuery[]; json?: { queries?: GenerationQuery[] } };

/** Whether the deployment set a Civitai API token, never the token itself. */
export function civitaiTokenStatus() {
  return { set: Boolean(process.env.CIVITAI_API_TOKEN) };
}

export function civitaiAssetUrl(value: string | URL) {
  const url = new URL(value);
  // Civitai's files download from Cloudflare R2.
  const allowed =
    isCivitaiDomain(url.hostname) ||
    url.hostname === "r2.cloudflarestorage.com" ||
    url.hostname.endsWith(".r2.cloudflarestorage.com");
  if (!allowed) throw new Error("Unsupported Civitai address.");
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443"))
    throw new Error("Unsupported Civitai address.");
  return url;
}

/** Follow provider redirects ourselves: credentials never go to the file CDN. */
export async function civitaiFetch(
  input: string | URL,
  init: RequestInit = {},
  { transport = fetch, token = process.env.CIVITAI_API_TOKEN, media = false }: FetchOptions = {},
) {
  let url = civitaiAssetUrl(input);
  for (let hop = 0; hop < 6; hop += 1) {
    const headers = new Headers(init.headers);
    headers.delete("authorization");
    if (!media && token && isCivitaiHost(url.hostname))
      headers.set("authorization", `Bearer ${token}`);
    let response;
    try {
      response = await transport(url, { ...init, headers, redirect: "manual" });
    } catch {
      throw new Error("Couldn't reach Civitai. Try again shortly.");
    }
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get("location");
    await response.body?.cancel();
    if (!location) throw new Error("Civitai returned an incomplete redirect.");
    url = civitaiAssetUrl(new URL(location, url));
  }
  throw new Error("Civitai redirected too many times.");
}

export async function limitedBody(response: Response, limit: number) {
  if (!response.body) throw new Error("The provider returned an empty response.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw new Error("The provider response is too large.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** `limit` caps the answer's size; a page of explicit models with their versions runs to 6 MB. */
export async function civitaiJson(
  pathname: string,
  { request = civitaiFetch, limit = 4 * 1024 * 1024 }: JsonOptions = {},
): Promise<unknown> {
  const response = await request(`https://civitai.com/api/v1/${pathname}`, {
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw Object.assign(
      new Error(
        response.status === 401 || response.status === 403
          ? "Civitai requires a token or access to this resource."
          : response.status === 404
            ? "That Civitai resource is unavailable."
            : response.status === 429
              ? "Civitai is busy. Try again shortly."
              : `Civitai answered HTTP ${response.status}.`,
      ),
      { status: response.status },
    );
  }
  try {
    return JSON.parse((await limitedBody(response, limit)).toString());
  } catch {
    throw new Error("Civitai returned unreadable metadata.");
  }
}

/** The public page retains generation associations omitted by the REST image API. */
export async function civitaiGenerationData(
  id: number,
  { request = civitaiFetch }: Pick<JsonOptions, "request"> = {},
) {
  if (!Number.isSafeInteger(id) || id < 1) throw new Error("Choose a valid Civitai image.");
  const response = await request(`https://civitai.com/images/${id}`, {
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error("The source generation associations are unavailable.");
  }
  const html = (await limitedBody(response, 8 * 1024 * 1024)).toString();
  const script = html.match(
    /<script\b(?=[^>]*\bid=["']__NEXT_DATA__["'])[^>]*>([\s\S]*?)<\/script>/i,
  );
  if (!script) return null;
  const state: QueryState | undefined = JSON.parse(script[1])?.props?.pageProps?.trpcState;
  const query = (state?.json?.queries || state?.queries || []).find(
    (entry) =>
      entry.queryKey?.[0]?.join(".") === "image.getGenerationData" &&
      entry.queryKey?.[1]?.input?.id === id,
  );
  return query?.state?.data || null;
}
