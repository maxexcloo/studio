import { createHash } from "node:crypto";
import { rm, stat, writeFile } from "node:fs/promises";

import { maxPromptCharacters } from "../../shared/queue.ts";
import { redlibPostId, subredditName } from "../../shared/redlib.ts";
import type { describeExternalImage } from "../assistant-routes.ts";
import { imageMimes } from "../domain/reference-names.ts";
import { imageRecipe, readImageMetadata } from "../image-metadata.ts";
import { maxUploadBytes, maxVideoBytes, readStreamUpload, saveUpload } from "../references.ts";
import { muxMp4Audio } from "../video-previews.ts";
import { storedResultSet } from "./records.ts";
import { findGalleryItem } from "./store.ts";

type RedlibOptions = { fetch?: typeof fetch; stop?: AbortSignal };
type RedlibImage = { path?: string; caption?: string };
type PostMedia = {
  title: string;
  author?: string;
  images: RedlibImage[];
  gallery: boolean;
  video?: string;
  hls?: string;
};
type PostAttachment = Pick<PostMedia, "images" | "video" | "hls">;
type Describe = (
  image: Parameters<typeof describeExternalImage>[2],
) => ReturnType<typeof describeExternalImage>;
type Recipe = ReturnType<typeof imageRecipe>;

/**
 * Import from Reddit: a post's media saved as the caller's uploads, each recording the post's link
 * and title (`source`). Every request goes to the owner's Redlib front end (STUDIO_REDLIB_URL),
 * which serves a post as HTML and proxies its images and video,
 * so Studio never fetches another host.
 */
function redlib() {
  const value = process.env.STUDIO_REDLIB_URL;
  if (!value) throw new Error("Set STUDIO_REDLIB_URL to import from Reddit.");
  return new URL(value).origin;
}
// Links people paste: Reddit's own and its short links, and Redlib's own.
const postHosts = new Set([
  "m.reddit.com",
  "new.reddit.com",
  "np.reddit.com",
  "old.reddit.com",
  "redd.it",
  "reddit.com",
  "www.reddit.com",
]);
const maxPageBytes = 5 * 1024 * 1024;
const redirects = 3;
const maxMetadataImages = 4;
const maxMetadataImageBytes = 4 * 1024 * 1024;

/** Whether a link is on Reddit or the owner's Redlib, before Redlib is required. */
export function isRedditLink(link: unknown) {
  let url;
  try {
    url = new URL(String(link || "").trim());
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase();
  const configured = [process.env.STUDIO_REDLIB_URL, process.env.STUDIO_REDLIB_EMBED_URL];
  return (
    ["http:", "https:"].includes(url.protocol) &&
    !url.username &&
    !url.password &&
    (postHosts.has(host) ||
      configured.some((value) => value && url.origin === new URL(value).origin))
  );
}

/** The Redlib path for a pasted Reddit post or gallery link. */
export function redditPostPath(link: unknown) {
  if (!isRedditLink(link)) throw new Error("Only Reddit post links can be imported.");
  redlib();
  const url = new URL(String(link).trim());
  const host = url.hostname.toLowerCase();
  const path = url.pathname;
  const community = /^(?:\/(?:r|u|user)\/[\w-]+)?/;
  const postPath = path.replace(community, "");
  const id = (
    host === "redd.it"
      ? path.match(/^\/(\w+)\/?$/)?.[1]
      : postPath.match(/^\/(?:gallery|comments)\/(\w+)(?:\/|$)/)?.[1]
  )?.toLowerCase();
  if (redlibPostId(id)) return `/comments/${id}`;
  // A share link keeps its path; Redlib resolves it to the post.
  const share = path.match(/^\/(?:r|u|user)\/[\w-]+\/s\/\w{1,64}(?:\/|$)/)?.[0];
  if (!share) throw new Error("Paste a link to a Reddit post.");
  return share;
}

const entities: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};
const decode = (text: string) =>
  text.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (whole, name) =>
    name[0] === "#" ? (numericEntity(name) ?? whole) : (entities[name.toLowerCase()] ?? whole),
  );

function numericEntity(name: string) {
  const hex = name[1]?.toLowerCase() === "x";
  const code = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
  return code <= 0x10ffff ? String.fromCodePoint(code) : undefined;
}

const htmlText = (text: string) =>
  decode(
    text
      .replace(/<[^>]+>/g, "")
      .replace(/\s+/g, " ")
      .trim(),
  );

/** A Redlib post page's title, author and its own media paths. */
function redditPostMedia(html: string): PostMedia {
  const heading = html.match(/<h1 class="post_title">([\s\S]*?)<\/h1>/)?.[1] || "";
  const title = htmlText(heading.replace(/<a\b[\s\S]*?<\/a>/g, ""));
  const media = html.match(/<!-- POST MEDIA -->([\s\S]*?)<!-- POST BODY -->/)?.[1] || "";
  const figures = [...media.matchAll(/<figure>([\s\S]*?)<\/figure>/g)];
  const images = figures.length
    ? figures.map(([, figure]) => {
        const path = figure.match(/<a href="(\/(?:img|preview)\/[^"]+)"/)?.[1];
        const caption = figure.match(/<figcaption>\s*<p>([\s\S]*?)<\/p>/)?.[1];
        return { path: path && decode(path), caption: caption ? htmlText(caption) : "" };
      })
    : [
        ...new Set(
          [...media.matchAll(/<a href="(\/(?:img|preview)\/[^"]+)"/g)].map(([, path]) =>
            decode(path),
          ),
        ),
      ].map((path) => ({ path }));
  // Redlib uses a direct video src by default and nested sources with its HLS preference.
  const video = [...media.matchAll(/<video\b[^>]*>|<source\b[^>]*>/gi)]
    .map(([tag]) =>
      /^<video\b/i.test(tag) || /\btype="video\/mp4"/i.test(tag)
        ? tag.match(/\bsrc="(\/(?:packaged|vid)\/[^"]+)"/i)?.[1]
        : undefined,
    )
    .find(Boolean);
  const hls = media.match(/<source\b[^>]*\bsrc="(\/hls\/[\w-]+\/[\w.-]+\.m3u8)"/i)?.[1];
  return {
    title,
    author: html.match(/<a class="post_author[^"]*" href="\/u(?:ser)?\/([\w-]{1,20})"/)?.[1],
    images,
    gallery: figures.length > 0 || images.length > 1,
    video: video && decode(video),
    hls,
  };
}

/** Reads a response's body, refusing one longer than `limit` bytes as it arrives. */
async function cappedBody(response: Response, limit: number, tooLarge: string) {
  if (Number(response.headers.get("content-length") || 0) > limit) {
    await response.body?.cancel();
    throw new Error(tooLarge);
  }
  if (!response.body) throw new Error("Redlib returned an empty response.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw new Error(tooLarge);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

const tagAttributes = String.raw`(?:[^<>"']|"[^"]*"|'[^']*')*`;
function statusMarker(tag: string, id: string, heading = false) {
  const opening = String.raw`<${tag}(?=[\s>])${tagAttributes}\sid\s*=\s*(?:"${id}"|'${id}'|${id})(?=[\s>])${tagAttributes}>`;
  const content = heading ? String.raw`\s*<h1(?=[\s>])${tagAttributes}>` : "";
  return new RegExp(String.raw`${opening}${content}([^<]*)</${heading ? "h1" : tag}\s*>`, "i");
}
const errorHeading = statusMarker("div", "error", true);
const wallHeading = statusMarker("div", "wall", true);
const subredditLabel = statusMarker("p", "sub_name");

/** A subreddit's state from its Redlib page, which names it as Reddit spells it (r/AskReddit). */
function subredditStatus(html: string, name: string) {
  const read = (marker: RegExp) => marker.exec(html)?.[1].trim().replace(/\s+/g, " ").toLowerCase();
  const error = read(errorHeading);
  if (error === `r/${name} has been banned from reddit`) return "banned";
  if (error === `r/${name} is a private community`) return "private";
  if (error !== undefined) return "unknown";
  const wall = read(wallHeading);
  if (wall === `r/${name} is quarantined` || wall === `r/${name} is gated`) return "restricted";
  if (read(subredditLabel) === `r/${name}`) return "available";
  return "unknown";
}

/**
 * Checks a subreddit through Redlib; anything that cannot establish its state reads unknown.
 */
export async function checkSubreddit(
  name: unknown,
  { fetch: fetcher = fetch, stop }: RedlibOptions = {},
) {
  if (typeof name !== "string" || !subredditName.test(name))
    throw new Error("Provide a valid subreddit name.");
  const timeout = AbortSignal.timeout(10_000);
  try {
    const response = await fetcher(new URL(`/r/${name}?limit=1`, redlib()), {
      redirect: "manual",
      headers: { Cookie: "show_nsfw=on" },
      signal: stop ? AbortSignal.any([stop, timeout]) : timeout,
    });
    const { status } = response;
    if (status < 200 || (status >= 300 && status < 400) || status === 429 || status >= 500) {
      await response.body?.cancel();
      return "unknown";
    }
    return subredditStatus((await cappedBody(response, maxPageBytes, "")).toString(), name);
  } catch {
    return "unknown";
  }
}

/** GETs a Redlib path, following only redirects that stay on Redlib. */
async function fromRedlib(
  fetcher: typeof fetch,
  route: string,
  signal = AbortSignal.timeout(30_000),
) {
  const origin = redlib();
  let url = new URL(route, origin);
  for (let hop = 0; ; hop++) {
    if (url.origin !== origin) throw new Error("Reddit sent the import somewhere else.");
    const response = await fetcher(url, {
      redirect: "manual",
      // Redlib shows a NSFW post only with this preference.
      headers: { Cookie: "show_nsfw=on" },
      signal,
    });
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location && hop < redirects) {
      await response.body?.cancel();
      url = new URL(location, url);
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(
        response.status === 404
          ? "That Reddit post wasn't found."
          : `Reddit returned ${response.status}.`,
      );
    }
    return { response, url };
  }
}

const responseMime = (response: Response) =>
  (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();

async function readPost(link: unknown, fetcher: typeof fetch, signal?: AbortSignal) {
  const route = redditPostPath(link);
  const { response, url } = await fromRedlib(fetcher, route, signal);
  const post = redditPostMedia(
    (await cappedBody(response, maxPageBytes, "That Reddit page is too large.")).toString(),
  );
  return { ...post, route: redditPostPath(url.href) };
}

/** Only recognised generation fields, never an ordinary EXIF caption treated as a prompt. */
function redditImageRecipe(buffer: Buffer) {
  const metadata = readImageMetadata(buffer);
  if (!metadata) return { inspected: false };
  const { parameters } = metadata.text;
  if (parameters && !/(?:^|\n)Steps:\s*\d|^\s*\{/.test(parameters)) delete metadata.text.parameters;
  return { inspected: true, recipe: imageRecipe(metadata) };
}

async function readRedditImage(
  fetcher: typeof fetch,
  path: string | undefined,
  limit: number,
  signal?: AbortSignal,
) {
  if (!path) throw new Error("That gallery image is not downloadable from Redlib.");
  const { response } = await fromRedlib(fetcher, path, signal);
  const mime = responseMime(response);
  if (!imageMimes.includes(mime)) {
    await response.body?.cancel();
    throw new Error("It isn't a PNG, JPEG or WebP image.");
  }
  return {
    mime,
    buffer: await cappedBody(
      response,
      limit,
      `Images can be up to ${Math.round(limit / 1024 / 1024)} MB.`,
    ),
  };
}

const singleImagePath = ({ images, video, hls }: PostAttachment) =>
  images.length === 1 && !video && !hls ? images[0].path : undefined;

export async function recreateRedditImage(
  link: unknown,
  describe: Describe,
  { fetch: fetcher = fetch, stop }: RedlibOptions = {},
) {
  const timeout = AbortSignal.timeout(30_000);
  const signal = stop ? AbortSignal.any([timeout, stop]) : timeout;
  const path = singleImagePath(await readPost(link, fetcher, signal));
  if (!path) throw new Error("Choose a Reddit post with one downloadable image.");
  const { buffer, mime } = await readRedditImage(fetcher, path, maxUploadBytes, signal);
  let recipe: Recipe | undefined;
  try {
    ({ recipe } = redditImageRecipe(buffer));
  } catch {
    // Unreadable metadata still leaves the image available to describe.
  }
  if (recipe?.prompt?.trim()) return { prompt: recipe.prompt.slice(0, maxPromptCharacters) };
  return describe({ bytes: buffer, mime, signal: stop });
}

export async function inspectRedditPost(
  link: unknown,
  {
    fetch: fetcher = fetch,
    checkMetadata = false,
    stop,
  }: RedlibOptions & { checkMetadata?: boolean } = {},
) {
  const timeout = AbortSignal.timeout(12_000);
  const signal = stop ? AbortSignal.any([timeout, stop]) : timeout;
  const { author, images, video, hls } = await readPost(link, fetcher, signal);
  const media = {
    author,
    images: images.length,
    videos: Number(Boolean(video || hls)),
    recreatable: Boolean(singleImagePath({ images, video, hls })),
  };
  let checked = 0;
  if (checkMetadata)
    for (const { path } of images.slice(0, maxMetadataImages)) {
      if (signal.aborted) break;
      try {
        const { buffer } = await readRedditImage(fetcher, path, maxMetadataImageBytes, signal);
        const { inspected, recipe } = redditImageRecipe(buffer);
        if (inspected) checked++;
        if (recipe) return { ...media, metadata: "present", checked };
      } catch {
        // An unreachable attachment cannot establish that the whole post has no metadata.
      }
    }
  const metadata = checked && checked === images.length ? "not-found" : "unavailable";
  return { ...media, metadata, checked };
}

async function readRedditMp4(fetcher: typeof fetch, route: string, signal?: AbortSignal) {
  const { response } = await fromRedlib(fetcher, route, signal);
  if (!response.body || !["video/mp4", "audio/mp4"].includes(responseMime(response))) {
    await response.body?.cancel();
    throw new Error("That Reddit video isn't an MP4.");
  }
  return response.body;
}

async function readRedditHls(fetcher: typeof fetch, route: string, name: string) {
  const signal = AbortSignal.timeout(30_000);
  const directory = route.slice(0, route.lastIndexOf("/") + 1);
  const resolve = (file: string, extension: "m3u8" | "mp4") => {
    if (!/^[\w.-]+$/.test(file) || !file.endsWith(`.${extension}`))
      throw new Error("Redlib returned an unsupported video playlist.");
    return directory + file;
  };
  const unsupported = () => new Error("Redlib returned an unsupported video playlist.");
  const playlist = async (file: string) => {
    const { response } = await fromRedlib(fetcher, file, signal);
    const text = (await cappedBody(response, 256 * 1024, "That Reddit playlist is too large."))
      .toString()
      .trim();
    if (!text.startsWith("#EXTM3U")) throw unsupported();
    return text;
  };
  const master = await playlist(route);
  const variant = [...master.matchAll(/^#EXT-X-STREAM-INF:([^\r\n]+)\r?\n([^#\r\n]+)/gm)].sort(
    (a, b) => bandwidth(b[1]) - bandwidth(a[1]),
  )[0];
  if (!variant) throw unsupported();
  const group = variant[1].match(/(?:^|,)AUDIO="([^"]+)"/)?.[1];
  const audio = group
    ? [...master.matchAll(/^#EXT-X-MEDIA:([^\r\n]+)/gm)]
        .map(([, attributes]) => attributes)
        .find((attributes) => attributes.match(/(?:^|,)GROUP-ID="([^"]+)"/)?.[1] === group)
        ?.match(/(?:^|,)URI="([^"]+)"/)?.[1]
    : undefined;
  if (group && !audio) throw unsupported();
  const track = async (file: string, limit = maxVideoBytes) => {
    const media = await playlist(resolve(file, "m3u8"));
    const segments = media.split(/\r?\n/).filter((line) => line && !line.startsWith("#"));
    const source = media.match(/^#EXT-X-MAP:URI="([^"]+)"/m)?.[1];
    // Reddit's CMAF renditions use byte ranges into one complete MP4 per track.
    if (
      !source ||
      !segments.length ||
      segments.some((segment) => segment !== source) ||
      !/^#EXT-X-ENDLIST$/m.test(media.replaceAll("\r", "")) ||
      /^#EXT-X-KEY:/m.test(media)
    )
      throw unsupported();
    const body = await readRedditMp4(fetcher, resolve(source, "mp4"), signal);
    return readStreamUpload(body, { name, mime: "video/mp4" }, limit);
  };
  const picture = await track(variant[2].trim());
  if (!audio) return picture;
  const output = `${picture.file}-muxed`;
  try {
    const sound = await track(audio, maxVideoBytes - picture.size);
    try {
      await writeFile(output, "", { flag: "wx", mode: 0o600 });
      await muxMp4Audio(picture.file, sound.file, output);
      return { ...picture, file: output, size: (await stat(output)).size };
    } finally {
      await rm(sound.file, { force: true });
    }
  } catch (error) {
    await rm(output, { force: true });
    throw error;
  } finally {
    await rm(picture.file, { force: true });
  }
}

const bandwidth = (attributes: string) =>
  Number(attributes.match(/(?:^|,)BANDWIDTH=(\d+)/)?.[1] || 0);

/** Saves a Reddit post's attached media as owner-scoped uploads. */
export async function importRedditPost(
  link: unknown,
  ownerId = "",
  { fetch: fetcher = fetch }: Pick<RedlibOptions, "fetch"> = {},
) {
  const { title, images, gallery, video, hls, route } = await readPost(link, fetcher);
  const source = { url: new URL(route, "https://www.reddit.com").href, title };
  if (!images.length) {
    if (!video && !hls) throw new Error("That Reddit post has no images or downloadable video.");
    const name = `${(title || "Reddit video").slice(0, 150)}.mp4`;
    const body = video
      ? await readRedditMp4(fetcher, video).catch((error) => {
          if (!hls) throw error;
        })
      : undefined;
    const upload = body
      ? await readStreamUpload(body, { name, mime: "video/mp4" })
      : await readRedditHls(fetcher, hls!, name);
    const { item } = await saveUpload({ ...upload, source }, ownerId);
    return { title, items: [item], failed: [] };
  }
  const setId = gallery
    ? `reddit-${createHash("sha256").update(route).digest("hex").slice(0, 32)}`
    : undefined;
  let createdAt = setId ? findGalleryItem({ ownerId, setId })?.createdAt : undefined;
  const items = [];
  const failed = [];
  for (const [index, { path, caption }] of images.entries()) {
    try {
      const { buffer, mime } = await readRedditImage(fetcher, path, maxUploadBytes);
      let recipe: Recipe | undefined;
      try {
        ({ recipe } = redditImageRecipe(buffer));
      } catch {
        // An unreadable metadata field does not make an otherwise valid image unimportable.
      }
      const model = recipe?.resources.find(({ role }) =>
        ["checkpoint", "diffusion_model"].includes(role),
      );
      const name = `${title || "Reddit image"} ${index + 1}`.slice(0, 160);
      const resultSet = setId
        ? storedResultSet({
            id: setId,
            title: title || "Reddit Gallery",
            index,
            caption,
            source: "reddit",
          })
        : undefined;
      const { item } = await saveUpload(
        {
          buffer,
          name,
          mime,
          source,
          resultSet: resultSet ?? undefined,
          createdAt,
          prompt: recipe?.prompt.slice(0, maxPromptCharacters),
          negative: recipe?.negative.slice(0, maxPromptCharacters),
          model: (model?.file || model?.name)?.slice(0, 300),
          ...(recipe && {
            settings: Object.fromEntries(
              Object.entries(recipe.settings).map(([key, value]) => [
                key,
                typeof value === "string" ? value.slice(0, 300) : value,
              ]),
            ),
          }),
        },
        ownerId,
      );
      createdAt ||= item.createdAt;
      items.push(item);
    } catch (error) {
      failed.push({
        image: index + 1,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return { title, items, failed, ...(setId && items.length && { setId }) };
}
