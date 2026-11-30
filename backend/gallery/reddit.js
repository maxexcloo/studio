import { imageMimes } from "../reference-names.js";
import { maxUploadBytes, readStreamUpload, saveUpload } from "../references.js";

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

/** Whether a link is on Reddit or the owner's Redlib, before Redlib is required. */
export function isRedditLink(link) {
  let url;
  try {
    url = new URL(String(link || "").trim());
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase();
  const own = process.env.STUDIO_REDLIB_URL;
  return (
    ["http:", "https:"].includes(url.protocol) &&
    (postHosts.has(host) || Boolean(own && host === new URL(own).hostname))
  );
}

/** The Redlib path for a pasted Reddit post or gallery link. */
export function redditPostPath(link) {
  if (!isRedditLink(link)) throw new Error("Only Reddit post links can be imported.");
  redlib();
  const url = new URL(String(link).trim());
  const host = url.hostname.toLowerCase();
  const id =
    host === "redd.it"
      ? url.pathname.match(/^\/(\w+)\/?$/)?.[1]
      : url.pathname.match(/^(?:\/r\/\w+)?\/(?:gallery|comments)\/(\w+)/)?.[1];
  if (id) return `/comments/${id}`;
  // A share link keeps its path; Redlib resolves it to the post.
  const share = url.pathname.match(/^\/r\/\w+\/s\/\w+/)?.[0];
  if (!share) throw new Error("Paste a link to a Reddit post.");
  return share;
}

const entities = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (text) =>
  text.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (whole, name) =>
    name[0] === "#"
      ? String.fromCodePoint(Number(name[1] === "x" ? `0${name.slice(1)}` : name.slice(1)))
      : (entities[name.toLowerCase()] ?? whole),
  );

/** A Redlib post page's title and its own media paths. */
function redditPostMedia(html) {
  const heading = html.match(/<h1 class="post_title">([\s\S]*?)<\/h1>/)?.[1] || "";
  // The flair is a link inside the heading.
  const title = decode(
    heading
      .replace(/<a\b[\s\S]*?<\/a>/g, "")
      .replace(/<[^>]+>/g, "")
      .replace(/\s+/g, " ")
      .trim(),
  );
  const media = html.match(/<!-- POST MEDIA -->([\s\S]*?)<!-- POST BODY -->/)?.[1] || "";
  const paths = [...media.matchAll(/<a href="(\/(?:img|preview)\/[^"]+)"/g)].map((match) =>
    decode(match[1]),
  );
  const video = [...media.matchAll(/<source\b[^>]*>/gi)]
    .map(([tag]) =>
      /\btype="video\/mp4"/i.test(tag)
        ? tag.match(/\bsrc="(\/(?:packaged|vid)\/[^"]+)"/i)?.[1]
        : undefined,
    )
    .find(Boolean);
  return { title, paths: [...new Set(paths)], video: video && decode(video) };
}

/** Reads a response's body, refusing one longer than `limit` bytes as it arrives. */
async function cappedBody(response, limit, tooLarge) {
  if (Number(response.headers.get("content-length") || 0) > limit) throw new Error(tooLarge);
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw new Error(tooLarge);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** GETs a Redlib path, following only redirects that stay on Redlib. */
async function fromRedlib(fetcher, route) {
  const origin = redlib();
  let url = new URL(route, origin);
  for (let hop = 0; ; hop++) {
    if (url.origin !== origin) throw new Error("Reddit sent the import somewhere else.");
    const response = await fetcher(url, {
      redirect: "manual",
      // Redlib shows a NSFW post only with this preference.
      headers: { Cookie: "show_nsfw=on" },
      signal: AbortSignal.timeout(30000),
    });
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location && hop < redirects) {
      url = new URL(location, url);
      continue;
    }
    if (!response.ok)
      throw new Error(
        response.status === 404
          ? "That Reddit post wasn't found."
          : `Reddit returned ${response.status}.`,
      );
    return response;
  }
}

const responseMime = (response) =>
  (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();

/**
 * Saves a Reddit post's attached media as `ownerId`'s uploads. Reports any failed gallery images.
 */
export async function importRedditPost(link, ownerId = "", { fetch: fetcher = fetch } = {}) {
  const route = redditPostPath(link);
  const page = await fromRedlib(fetcher, route);
  const { title, paths, video } = redditPostMedia(
    (await cappedBody(page, maxPageBytes, "That Reddit page is too large.")).toString(),
  );
  const source = { url: new URL(route, "https://www.reddit.com").href, title };
  if (!paths.length) {
    if (!video) throw new Error("That Reddit post has no images or downloadable video.");
    const response = await fromRedlib(fetcher, video);
    const mime = responseMime(response);
    if (mime !== "video/mp4") {
      await response.body?.cancel();
      throw new Error("That Reddit video isn't an MP4.");
    }
    const name = `${(title || "Reddit video").slice(0, 150)}.mp4`;
    const upload = await readStreamUpload(response.body, { name, mime });
    const { item } = await saveUpload({ ...upload, source }, ownerId);
    return { title, items: [item], failed: [] };
  }
  const items = [];
  const failed = [];
  for (const [index, imagePath] of paths.entries()) {
    try {
      const response = await fromRedlib(fetcher, imagePath);
      const mime = responseMime(response);
      if (!imageMimes.includes(mime)) throw new Error("It isn't a PNG, JPEG or WebP image.");
      const buffer = await cappedBody(
        response,
        maxUploadBytes,
        `Images can be up to ${Math.round(maxUploadBytes / 1024 / 1024)} MB.`,
      );
      const name = `${title || "Reddit image"} ${index + 1}`.slice(0, 160);
      items.push((await saveUpload({ buffer, name, mime, source }, ownerId)).item);
    } catch (error) {
      failed.push({ image: index + 1, error: error.message });
    }
  }
  return { title, items, failed };
}
