import dns from "node:dns";
import net from "node:net";

import { Agent, fetch as undiciFetch } from "undici";

import { mayUseFeature } from "../account-policy.ts";
import { type describeExternalImage, promptAssistantOff } from "../assistant-routes.ts";
import { type RouteAccount, directRoute } from "../domain/direct-route.ts";
import { imageMimes } from "../domain/reference-names.ts";
import { localRefusal } from "../http/route-access.ts";
import { detectLink } from "../library/sources.ts";
import { readStreamUpload, saveUpload } from "../references.ts";
import { logWarning } from "../runtime/crash-log.ts";
import {
  checkSubreddit,
  importRedditPost,
  inspectRedditPost,
  isRedditLink,
  recreateRedditImage,
} from "./reddit.ts";

/**
 * POST /api/gallery/import/link {url}: the gallery's Import › From URL. A Reddit post saves its
 * media as the caller's uploads (gallery/reddit.ts); a Civitai or Hugging Face link starts a
 * Library import, for administrators (library/routes.js `importLink`); any other link must be an
 * image or video itself, saved as one upload. Direct links are fetched only from public addresses.
 */
type UploadItem = Awaited<ReturnType<typeof saveUpload>>["item"];
type MediaResponse = Pick<Awaited<ReturnType<typeof undiciFetch>>, "body" | "headers">;
type MediaFetch = (link: string) => Promise<MediaResponse>;
type SourceImage = Parameters<typeof describeExternalImage>[2];
type LinkOptions = {
  importLink(account: RouteAccount, url: string): Promise<unknown>;
  uploaded?: (item: UploadItem) => void;
  fetchReddit?: typeof fetch;
  fetchMedia?: MediaFetch;
  describeImage?: (
    account: RouteAccount,
    image: SourceImage,
  ) => ReturnType<typeof describeExternalImage>;
};
type AddressFamily = number | string;
type Lookup = NonNullable<net.TcpNetConnectOpts["lookup"]>;

const mediaMimes = [...imageMimes, "video/mp4", "video/webm"];
const redirects = 3;

const blocked = new net.BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
  ["224.0.0.0", 3],
] as const)
  blocked.addSubnet(address, prefix, "ipv4");
for (const [address, prefix] of [
  ["::", 127],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const)
  blocked.addSubnet(address, prefix, "ipv6");
const privateAddress = (address: string, family: AddressFamily) =>
  blocked.check(address, family === 6 || family === "IPv6" ? "ipv6" : "ipv4");
const refusedAddress = () => new Error("That link points to a private address.");

/** Resolves a host as the connection does, refusing it when any address is private. */
const publicLookup: Lookup = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, "");
    if (
      !addresses.length ||
      addresses.some(({ address, family }) => privateAddress(address, family))
    )
      return callback(refusedAddress(), "");
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
};
const publicOnly = new Agent({ connect: { lookup: publicLookup } });

/** GETs a public link, following up to three redirects that stay on public http(s) addresses. */
export async function fetchPublic(link: string) {
  let url = new URL(link);
  for (let hop = 0; ; hop++) {
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
      throw new Error("Paste an http or https link.");
    // A literal address never reaches the lookup.
    const literal = url.hostname.replace(/^\[|\]$/g, "");
    if (net.isIP(literal) && privateAddress(literal, net.isIP(literal))) throw refusedAddress();
    const response = await undiciFetch(url, {
      redirect: "manual",
      dispatcher: publicOnly,
      signal: AbortSignal.timeout(60000),
    }).catch((error) => {
      throw error.cause?.message === refusedAddress().message
        ? error.cause
        : new Error("That link couldn't be reached.");
    });
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location && hop < redirects) {
      await response.body?.cancel();
      url = new URL(location, url);
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`That link answered ${response.status}.`);
    }
    return response;
  }
}

/** Saves the image or video a link points at as `ownerId`'s upload. */
export async function importMediaLink(
  link: string,
  ownerId = "",
  { fetch: fetcher = fetchPublic }: { fetch?: MediaFetch } = {},
) {
  const response = await fetcher(link);
  const mime = String(response.headers.get("content-type") || "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  if (!mediaMimes.includes(mime)) {
    await response.body?.cancel();
    throw new Error("That link isn't a PNG, JPEG or WebP image or an MP4 or WebM video.");
  }
  const url = new URL(link);
  const name = decodeURIComponent(url.pathname.split("/").pop() || "") || url.hostname;
  if (!response.body) throw new Error("That link has no media to import.");
  const upload = await readStreamUpload(
    response.body as unknown as Parameters<typeof readStreamUpload>[0],
    { name, mime },
  );
  return (await saveUpload({ ...upload, source: { url: url.href } }, ownerId)).item;
}

/** A link a Library import resolves (Civitai or Hugging Face), rather than one to fetch. */
function libraryLink(link: string) {
  try {
    detectLink(link);
    return true;
  } catch {
    return false;
  }
}

/**
 * `importLink(account, url)` starts a Library import; `uploaded(item)` hears of each saved upload,
 * for image search.
 */
export function registerLinkImportRoute(
  app: object,
  {
    importLink,
    uploaded = () => {},
    fetchReddit = fetch,
    fetchMedia = fetchPublic,
    describeImage,
  }: LinkOptions,
) {
  directRoute(
    app,
    "POST",
    "/api/gallery/import/reddit/inspect",
    async (account, { body, stop }) => {
      const refused = account ? null : localRefusal(account);
      if (refused) return refused;
      try {
        const result = await inspectRedditPost(body?.url, {
          fetch: fetchReddit,
          checkMetadata: body?.checkMetadata === true,
          stop,
        });
        return { status: 200, payload: { ok: true, ...result } };
      } catch (error) {
        return {
          status: 400,
          payload: { error: error instanceof Error ? error.message : String(error) },
        };
      }
    },
    { stopOnDisconnect: true },
  );
  if (describeImage)
    directRoute(
      app,
      "POST",
      "/api/gallery/import/reddit/recreate",
      async (account, { body, stop }) => {
        if (account && !mayUseFeature(account, "promptAssistant"))
          return { status: 403, payload: { error: promptAssistantOff } };
        const payload = await recreateRedditImage(
          body?.url,
          (image: SourceImage) => describeImage(account, image),
          {
            fetch: fetchReddit,
            stop,
          },
        );
        return { status: 200, payload };
      },
      { stopOnDisconnect: true },
    );
  directRoute(
    app,
    "POST",
    "/api/gallery/import/reddit/status",
    async (account, { body, stop }) => {
      const refused = account ? null : localRefusal(account);
      if (refused) return refused;
      try {
        const status = await checkSubreddit(body?.subreddit, { fetch: fetchReddit, stop });
        return { status: 200, payload: { status } };
      } catch (error) {
        return {
          status: 400,
          payload: { error: error instanceof Error ? error.message : String(error) },
        };
      }
    },
    { stopOnDisconnect: true },
  );
  directRoute(app, "POST", "/api/gallery/import/link", async (account, { body }) => {
    const refused = account ? null : localRefusal(account);
    if (refused) return refused;
    const link = String(body?.url || "").trim();
    try {
      if (libraryLink(link)) {
        const admin = localRefusal(account);
        if (admin) return admin;
        return { status: 201, payload: { ok: true, import: await importLink(account, link) } };
      }
      if (isRedditLink(link)) {
        const result = await importRedditPost(link, account?.userId || "", { fetch: fetchReddit });
        for (const item of result.items) uploaded(item);
        if (result.failed.length)
          logWarning("Reddit import failed", {
            account: account?.userId,
            imported: result.items.length,
            failed: result.failed.length,
            reason: result.failed[0].error,
          });
        return {
          status: result.items.length ? 201 : 422,
          payload: {
            ok: result.items.length > 0,
            title: result.title,
            imported: result.items.length,
            ...(result.setId && { setId: result.setId }),
            failed: result.failed,
            ...(result.items.length
              ? {}
              : { error: `None of that post's images could be saved: ${result.failed[0].error}` }),
          },
        };
      }
      let url;
      try {
        url = new URL(link);
      } catch {
        throw new Error("Paste a link to an image, a video or a Reddit post.");
      }
      const item = await importMediaLink(url.href, account?.userId || "", { fetch: fetchMedia });
      uploaded(item);
      return { status: 201, payload: { ok: true, imported: 1, failed: [] } };
    } catch (error) {
      logWarning("Link import failed", {
        account: account?.userId,
        reason: error instanceof Error ? error.message : String(error),
      });
      return {
        status: 400,
        payload: { error: error instanceof Error ? error.message : String(error) },
      };
    }
  });
}
