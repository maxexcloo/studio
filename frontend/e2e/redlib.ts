// Stands in for the owner's Redlib (kubelab apps/base/redlib): its listings' RSS, which Studio
// lists natively, its post pages with a stub of the embed's bridge that answers Studio's messages
// as the real one does, and post media under /img/: `gone` media is missing and `slow` media takes
// a moment. /quiet has no bridge. Specs never reach Reddit or Redlib.
import { once } from "node:events";
import { type ServerResponse, createServer } from "node:http";

import { solidPng } from "./fixtures";

const posts = [
  { id: "heron1", title: "A heron at dawn", images: 1 },
  { id: "flock2", title: "A flock over the bay", images: 2 },
  { id: "gone3", title: "A heron long gone", images: 1 },
  { id: "slow4", title: "A slow egret", images: 1 },
];

/** The bridge's contract: identify numbers new history entries and reports the page and post. */
const bridge = (post: unknown) => `<script>
const post = ${JSON.stringify(post)};
addEventListener("message", (event) => {
  if (event.source !== parent) return;
  if (event.data?.type === "studio:redlib:reload") return location.reload();
  if (event.data?.type !== "studio:redlib:identify") return;
  let entry = history.state?.studioEntry;
  const fresh = typeof entry !== "number" && typeof event.data.entry === "number";
  if (fresh) {
    entry = event.data.entry;
    history.replaceState({ ...history.state, studioEntry: entry }, "");
  }
  parent.postMessage({ type: "studio:redlib:post", postId: post?.id ?? null,
    path: location.pathname + location.search, entry, fresh, post }, event.origin);
});
</script>`;

const link = (href: string, text: string) => `<li><a href="${href}">${text}</a></li>`;

function page(response: ServerResponse, title: string, body: string, post: unknown = null) {
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end(
    `<!doctype html><html><head><title>${title}</title>${bridge(post)}</head>` +
      `<body><h1>${title}</h1>${body}</body></html>`,
  );
}

function listing(response: ServerResponse, title: string) {
  page(
    response,
    title,
    `<ul>${posts.map(({ id, title: name }) => link(`/r/birds/comments/${id}/`, name)).join("")}` +
      `${link("/r/birds", "r/birds")}${link("/user/heronwatcher", "u/heronwatcher")}</ul>`,
  );
}

/** A listing's RSS as Redlib writes it: each post's link, author, date and media. */
function feed(response: ServerResponse) {
  const site = "https://redlib.example";
  const items = posts.map(({ id, title, images }) => {
    const media = Array.from({ length: images }, (_, index) => `${site}/img/${id}-${index}.png`)
      .map((src) => `<a href="${src}"><img src="${src}" width="100%" /></a><br/>`)
      .join("");
    return (
      `<item><title>${title}</title><link>${site}/r/birds/comments/${id}/post/</link>` +
      `<author>heronwatcher</author><pubDate>Mon, 7 Dec 2026 01:20:15 +0000</pubDate>` +
      `<content:encoded><![CDATA[${media}]]></content:encoded></item>`
    );
  });
  response.writeHead(200, { "content-type": "application/rss+xml" });
  response.end(
    `<?xml version="1.0" encoding="utf-8"?><rss version="2.0" ` +
      `xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>Birds</title>` +
      `${items.join("")}</channel></rss>`,
  );
}

function serve(path: string, response: ServerResponse) {
  if (path.endsWith(".rss")) return feed(response);
  if (path.startsWith("/img/gone")) return response.writeHead(404).end();
  if (path.startsWith("/img/")) {
    response.writeHead(200, { "content-type": "image/png" });
    const image = solidPng(8, 8, [70, 110, 160]);
    if (path.startsWith("/img/slow")) return void setTimeout(() => response.end(image), 1500);
    return response.end(image);
  }
  if (path === "/quiet") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return response.end("<!doctype html><title>Quiet</title><h1>Quiet</h1>");
  }
  const post = posts.find(({ id }) => new RegExp(`^/r/birds/comments/${id}(?:/|$)`).test(path));
  if (post) {
    const media = Array.from({ length: post.images }, (_, index) => ({
      kind: "image",
      path: `/img/${post.id}-${index}.png`,
    }));
    const images = media.map(({ path: src }) => `<img alt="" src="${src}">`).join("");
    return page(
      response,
      post.title,
      `${images}<ul>${link("/user/heronwatcher", "u/heronwatcher")}</ul>`,
      { id: post.id, title: post.title, author: "heronwatcher", subreddit: "birds", media },
    );
  }
  if (path.startsWith("/user/heronwatcher")) return listing(response, "u/heronwatcher");
  if (path.startsWith("/r/birds")) return listing(response, "r/birds");
  if (path.startsWith("/search")) return listing(response, "Search results");
  if (/^\/(?:\w+)?$/.test(path)) return listing(response, "Front page");
  response.writeHead(404).end();
}

/** Starts the stand-in; Studio lists it, frames its post pages and imports its media. */
export async function startRedlib() {
  const server = createServer((request, response) =>
    serve(new URL(request.url!, "http://redlib.invalid").pathname, response),
  ).listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as { port: number };
  return { origin: `http://127.0.0.1:${port}`, close: () => server.close() };
}
