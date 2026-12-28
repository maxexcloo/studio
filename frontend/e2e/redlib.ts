// Stands in for Studio's Redlib: its listings' and posts' RSS, the pages that add their scores,
// comments and subreddits, and post media under /img/: `gone` media is missing, `slow` media takes a moment and the flock's
// first picture carries Automatic1111's settings. The share link /r/birds/s/Heron1x leads to the
// first post. Each post's own feed holds one comment. The user `hidden` has an empty profile. A subreddit named own_<suffix> lists the same
// posts under IDs ending in that suffix, for a spec that saves or imports one. Specs never reach Reddit or Redlib.
import { once } from "node:events";
import { type ServerResponse, createServer } from "node:http";
import { crc32 } from "node:zlib";

import { solidPng } from "./fixtures";

const posts = [
  { id: "heron1", title: "A heron at dawn", images: 1 },
  { id: "flock2", title: "A flock over the bay", images: 2 },
  { id: "gone3", title: "A heron long gone", images: 1 },
  { id: "slow4", title: "A slow egret", images: 1 },
];

const site = "https://redlib.example";
const date = "Mon, 7 Dec 2026 01:20:15 +0000";

/** The posts of a path's subreddit. */
const postsAt = (path: string) => {
  const own = /^\/r\/own_(\w+?)(?:\.rss|\/|$)/.exec(path)?.[1] ?? "";
  return posts.map((post) => ({
    ...post,
    id: post.id + own,
    subreddit: own ? `own_${own}` : "birds",
  }));
};

/** A post as Redlib's RSS writes it: its link, author, date and media. */
function postItem({ id, images, subreddit, title }: ReturnType<typeof postsAt>[number]) {
  const media = Array.from({ length: images }, (_, index) => `${site}/img/${id}-${index}.png`)
    .map((src) => `<a href="${src}"><img src="${src}" width="100%" /></a><br/>`)
    .join("");
  return (
    `<item><title>${title}</title><link>${site}/r/${subreddit}/comments/${id}/post/</link>` +
    `<author>heronwatcher</author><pubDate>${date}</pubDate>` +
    `<content:encoded><![CDATA[${media}]]></content:encoded></item>`
  );
}

/** A comment as a post's feed writes it, linking to no post. */
const commentItem = (title: string) =>
  `<item><title>u/robin on ${title}</title><link>${site}</link><author>robin</author>` +
  `<pubDate>${date}</pubDate><content:encoded><![CDATA[<div class="md"><p>What a ` +
  `patient bird.</p></div>]]></content:encoded></item>`;

/** A listing's page: what its feed leaves out, and one subreddit's own details. */
const listingPage = (path: string) =>
  `<div id="posts">${postsAt(path)
    .map(
      ({ id, subreddit, title }) =>
        `<div class="post" id="${id}"><h2 class="post_title"><a class="post_flair"><span>Photo` +
        `</span></a><a href="/r/${subreddit}/comments/${id}/post/">${title}</a></h2>` +
        `<div class="post_score" title="2035">2k</div>` +
        `<a class="post_comments" title="1 comments">1 comments</a></div>`,
    )
    .join("")}</div>${/^\/r\/\w+(?:\/|$)/.test(path) ? subredditMeta : ""}`;

/** A subreddit's own details, which its page alone shows. */
const subredditMeta =
  `<div id="sub_meta"><p id="sub_name">r/birds</p><p id="sub_description">Birds of every feather` +
  `</p><div id="sub_details">` +
  `<label>Members</label><div title="2400">2.4k</div></div></div>`;

/** A comment on a user's page of comments, under the post it answers. */
const userComment =
  `<div class="comment user-comment"><div class="comment_left"><p class="comment_score" title="12">12</p>` +
  `</div><details class="comment_right" open><summary class="comment_data"><a class="comment_link" ` +
  `href="/r/birds/comments/heron1/post/#c1" title="A heron at dawn">A heron at dawn</a></summary>` +
  `<p class="comment_body"><div class="md"><p>The light on its wings!</p></div></p></details></div>`;

/** A user's page: their posts, then who they are. */
const userPage = (path: string) =>
  `<div id="posts">${path.endsWith("/comments") ? userComment : ""}</div><aside><div class="panel" id="user"><h1 id="user_title">Robin</h1>` +
  `<p id="user_name">u/${path.split("/")[2]}</p><div id="user_description">I photograph herons at dawn.` +
  `</div><div id="user_details"><label>Karma</label><label>Created</label><div>48213</div>` +
  `<div>Mar 02 '19</div></div></div></aside>`;

/** A search's communities: one subreddit, whatever is asked. */
const communitiesPage =
  `<a class="search_subreddit" href="/r/herons"><p><span class="search_subreddit_name">r/herons` +
  `</span><span class="search_subreddit_members" title="2400 Members">2.4k Members</span></p></a>`;

function page(response: ServerResponse, html: string) {
  response.writeHead(200, { "content-type": "text/html" });
  response.end(html);
}

function feed(response: ServerResponse, items: string[]) {
  response.writeHead(200, { "content-type": "application/rss+xml" });
  response.end(
    `<?xml version="1.0" encoding="utf-8"?><rss version="2.0" ` +
      `xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>Birds</title>` +
      `${items.join("")}</channel></rss>`,
  );
}

/** A PNG with Automatic1111's `parameters` text chunk ahead of its image, as A1111 writes it. */
function withParameters(image: Buffer, parameters: string) {
  const data = Buffer.from(`parameters\0${parameters}`, "latin1");
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write("tEXt", 4, "latin1");
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + data.length)), 8 + data.length);
  // After the signature and the 25-byte IHDR chunk.
  return Buffer.concat([image.subarray(0, 33), chunk, image.subarray(33)]);
}

function serve({ pathname: path, searchParams }: URL, response: ServerResponse) {
  // A share link redirects to its post, as Redlib does after following Reddit's own redirect.
  if (path === "/r/birds/s/Heron1x")
    return void response.writeHead(302, { location: "/r/birds/comments/heron1/post/" }).end();
  const thread = /^\/(?:r\/\w+\/)?comments\/(\w+)\.rss$/.exec(path);
  const post = thread && postsAt(path).find(({ id }) => id === thread[1]);
  if (post) return feed(response, [commentItem(post.title), postItem(post)]);
  // A hidden profile lists nothing, though a search still finds its posts.
  if (path.startsWith("/user/hidden/")) return feed(response, []);
  if (path.endsWith(".rss")) return feed(response, postsAt(path).map(postItem));
  if (searchParams.get("type") === "communities") return page(response, communitiesPage);
  if (/^\/(?:r\/[\w+]+\/?)?(?:\w+)?$/.test(path)) return page(response, listingPage(path));
  if (/^\/user\/\w+(?:\/\w+)?$/.test(path)) return page(response, userPage(path));
  if (path.startsWith("/img/gone")) return response.writeHead(404).end();
  if (path.startsWith("/img/")) {
    response.writeHead(200, { "content-type": "image/png" });
    const plain = solidPng(8, 8, [70, 110, 160]);
    // The flock's first picture was made with Automatic1111, which left its settings in the file.
    const image = path.startsWith("/img/flock2-0")
      ? withParameters(
          plain,
          "a flock over the bay, dusk\nSteps: 20, Seed: 1234, Model: dreamshaper_8",
        )
      : plain;
    if (path.startsWith("/img/slow")) return void setTimeout(() => response.end(image), 1500);
    return response.end(image);
  }
  response.writeHead(404).end();
}

/** Starts the stand-in; Studio lists it and imports its media. */
export async function startRedlib() {
  const server = createServer((request, response) =>
    serve(new URL(request.url!, "http://redlib.invalid"), response),
  ).listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as { port: number };
  return { origin: `http://127.0.0.1:${port}`, close: () => server.close() };
}
