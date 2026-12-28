// Stands in for Civitai (its API and pictures over https) and Redlib (http), for fixture-browse.sh: node fixture-browse.mjs <port>, https on the next.

import { createHash } from "node:crypto";
import { readFileSync, readdirSync, createReadStream, statSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as tls } from "node:https";
import { crc32 } from "node:zlib";
const P = Number(process.argv[2]),
  S = `https://localhost:${P + 1}`,
  dir = process.env.STUDIO_FIXTURE ?? "/tmp/browse-fixture";
const names = [
  "blossom",
  "boardwalk",
  "boathouse",
  "breakwater",
  "desert",
  "dunes",
  "grapes",
  "headland",
  "lighthouse",
  "mug",
  "peak",
  "port",
  "ridge",
  "rowboats",
  "snowfield",
  "tea",
];
const sizes = [
    [832, 1216],
    [1216, 832],
    [1024, 1024],
    [768, 1344],
    [1344, 768],
    [896, 1152],
  ],
  clips = [
    [720, 1280],
    [1280, 720],
    [720, 720],
  ],
  clipNames = ["clouds", "dunes", "ridge"];
const r = (n, m) => (Math.imul(n ^ 0x9e3779b9, 0x85ebca6b) >>> 7) % m;
const prompts = {
  blossom: "Red gum blossom, macro, soft light",
  boardwalk: "A boardwalk to the sea at noon",
  boathouse: "A blue boathouse on still water",
  breakwater: "A striped beacon on a breakwater",
  desert: "Dry desert hills under haze",
  dunes: "Sand dunes in low light",
  grapes: "A bowl of dark grapes",
  headland: "A green headland in wind",
  lighthouse: "A white lighthouse at dusk",
  mug: "A mug of coffee on timber",
  peak: "A snowy peak in alpenglow",
  port: "A container port across flat water",
  ridge: "A mountain ridge above a lake",
  rowboats: "Rowboats moored side by side",
  snowfield: "A snowfield range, early sun",
  tea: "A glass cup of black tea",
  clouds: "Lenticular clouds over a range, time lapse",
};
const creators = ["marlow", "saltpan", "juniper_k", "northlight", "tidewater"];
const bases = [
  "Flux.1 D",
  "SDXL 1.0",
  "Illustrious",
  "Pony",
  "Wan Video 2.2 T2V-A14B",
  "LTXV2",
  "Krea 2",
];
const png = (() => {
  // a PNG with A1111 settings
  const make = (n, text) => {
    const b = readFileSync(`${dir}/pics/${n}.png`),
      d = Buffer.from(`parameters\0${text}`, "latin1"),
      c = Buffer.alloc(12 + d.length);
    c.writeUInt32BE(d.length, 0);
    c.write("tEXt", 4, "latin1");
    d.copy(c, 8);
    c.writeUInt32BE(crc32(c.subarray(4, 8 + d.length)), 8 + d.length);
    return Buffer.concat([b.subarray(0, 33), c, b.subarray(33)]);
  };
  return {
    tea: make(
      "tea",
      "A glass cup of black tea, morning light <lora:ink_wash:0.8>\nNegative prompt: blurry\nSteps: 24, Sampler: DPM++ 2M, CFG scale: 6, Seed: 1234, Size: 832x1216, Model: dreamshaper_8",
    ),
    mug: make(
      "mug",
      "A mug of coffee on timber, soft window light\nSteps: 20, Seed: 99, Model: flux1-dev",
    ),
  };
})();
const lora = (v) => {
  const h = Buffer.from(
      JSON.stringify({
        __metadata__: { ss_base_model_version: "flux1", v: String(v) },
        "a.lora_A.weight": { dtype: "F32", shape: [1, 1], data_offsets: [0, 4] },
        "a.lora_B.weight": { dtype: "F32", shape: [1, 1], data_offsets: [4, 8] },
      }),
    ),
    n = Buffer.alloc(8);
  n.writeBigUInt64LE(BigInt(h.length));
  return Buffer.concat([n, h, Buffer.alloc(8)]);
};
const image = (id, video) => {
  const list = video ? clips : sizes,
    [w, h] = list[r(id, list.length)],
    n = video ? clipNames[id % 3] : names[r(id * 7, 16)],
    prompt = id % 5 !== 3;
  return {
    id,
    url: `${S}/key/${n}-${w}x${h}/original=true/${id}.${video ? "mp4" : "jpeg"}`,
    type: video ? "video" : "image",
    width: w,
    height: h,
    nsfwLevel: id % 11 === 0 ? "Soft" : "None",
    username: creators[r(id * 3, 5)],
    postId: 9000000 + Math.floor(id / 4),
    createdAt: new Date(Date.UTC(2026, 11, 20) - (id % 100000) * 3.6e6).toISOString(),
    baseModel: bases[r(id * 5, 7)],
    stats: {
      likeCount: r(id, 900),
      heartCount: r(id * 2, 300),
      laughCount: r(id, 20),
      cryCount: 0,
      commentCount: r(id, 9),
    },
    tags: [
      { id: 1, name: "landscape" },
      { id: 2 + r(id, 3), name: ["water", "mountain", "still life"][r(id, 3)] },
    ],
    meta: prompt
      ? {
          prompt: prompts[n],
          negativePrompt: "blurry",
          steps: 20 + r(id, 20),
          cfgScale: 4,
          sampler: "Euler",
          seed: 1000 + id,
          Model: "flux1-dev",
          ...(video ? { duration: 8 } : {}),
          civitaiResources:
            id % 2
              ? [{ type: "lora", modelVersionId: (100 + r(id, 40)) * 10 + 1, weight: 0.8 }]
              : [],
        }
      : null,
  };
};
const types = ["LORA", "LORA", "LORA", "Checkpoint", "LoCon", "TextualInversion", "Workflows"];
const model = (id) => {
  const type = types[r(id, 7)],
    n = names[id % 16],
    base = bases[r(id * 13, 7)];
  return {
    id,
    name: `${["Ink Wash", "Soft Harbour", "Low Sun", "Paper Grain", "Slow Water", "Winter Glass"][r(id, 6)]} ${id}`,
    type,
    nsfw: false,
    description: `<p>A look trained on <strong>${n}</strong> photographs.</p><ul><li>Use at 0.8</li><li>Works best in low light</li></ul><p>See <a href="https://civitai.com/models/${100 + ((id + 1) % 80)}">the companion model</a>.</p>`,
    tags: ["style", n, "landscape"],
    creator: { username: creators[r(id * 3, 5)] },
    stats: { downloadCount: 100000 - (id - 100) * 937, thumbsUpCount: 9000 - (id - 100) * 71 },
    allowNoCredit: id % 2 === 0,
    allowCommercialUse: id % 3 ? ["Image", "Rent"] : [],
    allowDerivatives: true,
    allowDifferentLicense: id % 2 === 0,
    modelVersions: [2, 1].map((k) => version(id * 10 + k, id, k, base, type)),
  };
};
const version = (vid, id, k, base, type) => {
  const file = lora(vid);
  return {
    id: vid,
    name: `v${k}`,
    baseModel: base,
    publishedAt: new Date(Date.UTC(2026, 9 + k, 1 + (id % 27))).toISOString(),
    trainedWords: type === "LORA" ? [`inkstyle${id}`, "soft wash, low contrast"] : [],
    availability: k === 2 && id % 9 === 0 ? "EarlyAccess" : "Public",
    files: [
      {
        id: vid * 10,
        name: `model_${vid}.safetensors`,
        type: "Model",
        sizeKB: 220000 + id,
        primary: true,
        downloadUrl: `${S}/api/download/models/${vid}`,
        pickleScanResult: "Success",
        virusScanResult: "Success",
        metadata: { format: "SafeTensor" },
        hashes: { SHA256: createHash("sha256").update(file).digest("hex").toUpperCase() },
      },
    ],
    images:
      id % 17 === 0
        ? []
        : Array.from({ length: 3 + (id % 4) }, (_, i) => {
            const m = image(
              500000 + vid * 10 + i,
              base.startsWith("Wan") || base.startsWith("LTX"),
            );
            return {
              id: m.id,
              url: m.url,
              type: m.type,
              nsfwLevel: 1,
              width: m.width,
              height: m.height,
              hasPositivePrompt: !!m.meta,
            };
          }),
  };
};
const json = (res, body, status = 200) => (
  res.writeHead(status, { "content-type": "application/json" }),
  res.end(JSON.stringify(body))
);
const lists = new Map([[31, { id: 31, name: "Harbours", items: [1007, 1012, 1020] }]]);
function civitai(path, q, res, input) {
  if (path === "/v1/enums") return json(res, { ActiveBaseModel: bases });
  if (path === "/v1/me") return json(res, { id: 1, username: "marlow" });
  if (path.startsWith("/trpc/")) {
    const reply = (value) => json(res, { result: { data: { json: value } } });
    const arg = input?.json ?? JSON.parse(q.get("input") ?? "{}").json ?? {};
    if (path.endsWith("commentv3.getSection")) {
      const at = Number(arg.cursor ?? 0),
        N = arg.entityId % 3 === 2 ? 0 : 6;
      const comments = [],
        rootIds = [],
        children = {};
      for (let i = at; i < Math.min(at + 4, N); i++) {
        const id = 100 + i * 10;
        rootIds.push(id);
        comments.push({
          id,
          content: `<p>${["Lovely light on this one.", "What strength did you use? I tried **0.8** and it burns a little.", "The horizon is a touch high, but the colour is right.", "Reminds me of the Bay of Fires."][i % 4]}</p>`,
          createdAt: "2026-12-0" + (1 + i) + "T04:00:00Z",
          reactionCount: i * 3,
          user: { username: creators[i % 5] },
        });
        if (i % 2 === 0) {
          children[id] = { ids: [id + 1] };
          comments.push({
            id: id + 1,
            content: "<p>Thank you! About 0.7.</p>",
            createdAt: "2026-12-0" + (2 + i) + "T04:00:00Z",
            reactionCount: 1,
            user: { username: "marlow" },
          });
        }
      }
      return reply({ comments, rootIds, children, nextCursor: at + 4 < N ? String(at + 4) : "" });
    }
    if (path.endsWith("getAllUser"))
      return reply(
        [...lists.values()].map((l) => ({
          id: l.id,
          name: l.name,
          read: "Private",
          write: "Private",
          type: "Image",
          isOwner: true,
        })),
      );
    return reply([]);
  }
  if (path === "/v1/creators")
    return json(res, {
      items: creators
        .filter((c) => c.includes((q.get("query") ?? "").toLowerCase()))
        .map((username, i) => ({
          username,
          modelCount: 4 + i * 7,
          image: `${S}/key/${names[i]}-1024x1024/original=true/${i}.jpeg`,
        })),
    });
  let m;
  if ((m = /^\/v1\/models\/(\d+)$/.exec(path))) return json(res, model(+m[1]));
  if ((m = /^\/v1\/model-versions\/(\d+)$/.exec(path))) {
    const id = Math.floor(m[1] / 10),
      all = model(id);
    return json(res, {
      ...all.modelVersions.find((v) => v.id == m[1]),
      modelId: id,
      model: { name: all.name, type: all.type },
    });
  }
  const limit = Number(q.get("limit") || 60),
    page = Number(q.get("cursor") || q.get("page") || 1);
  if (path === "/v1/models") {
    const ids = q
        .getAll("ids")
        .flatMap((s) => s.split(","))
        .map(Number),
      kinds = q.getAll("types"),
      base = q.getAll("baseModels"),
      text = (q.get("query") ?? "").toLowerCase();
    let all = (ids[0] ? ids : Array.from({ length: 240 }, (_, i) => 100 + i))
      .map(model)
      .filter(
        (x) =>
          (!kinds.length || kinds.includes(x.type)) &&
          (!base.length || base.includes(x.modelVersions[0].baseModel)) &&
          (!q.get("username") || x.creator.username === q.get("username")) &&
          (!q.get("tag") || x.tags.includes(q.get("tag"))) &&
          (!text || x.name.toLowerCase().includes(text)),
      );
    if (["Newest"].includes(q.get("sort"))) all.reverse();
    const items = all.slice((page - 1) * limit, page * limit);
    return json(res, {
      items,
      metadata: page * limit < all.length ? { nextCursor: String(page + 1) } : {},
    });
  }
  if (path === "/v1/images") {
    const ids = (q.get("ids") ?? q.get("imageId") ?? "").split(",").filter(Boolean).map(Number),
      video = q.get("type") === "video";
    if (ids.length)
      return json(res, {
        items: ids.map((id) => image(id, id >= 700000 || (id > 500000 && r(id, 2) === 5))),
        metadata: {},
      });
    if (q.get("postId")) {
      const p = +q.get("postId") - 9000000;
      return json(res, {
        items: page > 1 ? [] : [0, 1, 2, 3].map((i) => image(p * 4 + i, p * 4 >= 700000)),
        metadata: {},
      });
    }
    let all = Array.from({ length: video ? 120 : 900 }, (_, i) =>
      image((video ? 700000 : 1000) + i, video),
    );
    const base = q.getAll("baseModels");
    if (base.length) all = all.filter((x) => base.includes(x.baseModel));
    if (q.get("username")) all = all.filter((x) => x.username === q.get("username"));
    if (q.get("sort") === "Oldest") all.reverse();
    if (q.get("modelId") || q.get("modelVersionId"))
      all = all.slice(+(q.get("modelId") ?? q.get("modelVersionId")) % 50, 90);
    const items = all.slice((page - 1) * limit, page * limit);
    return json(res, {
      items,
      metadata: page * limit < all.length ? { nextCursor: String(page + 1) } : {},
    });
  }
  json(res, { error: "Not found" }, 404);
}
function file(req, res, name, type) {
  const size = statSync(name).size,
    range = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? "");
  const head = { "content-type": type, "accept-ranges": "bytes" };
  if (range) {
    const a = +range[1],
      b = range[2] ? Math.min(+range[2], size - 1) : size - 1;
    res.writeHead(206, {
      ...head,
      "content-range": `bytes ${a}-${b}/${size}`,
      "content-length": b - a + 1,
    });
    return createReadStream(name, { start: a, end: b }).pipe(res);
  }
  res.writeHead(200, { ...head, "content-length": size });
  createReadStream(name).pipe(res);
}
function media(req, res, url) {
  let m;
  if ((m = /^\/api\/download\/models\/(\d+)/.exec(url.pathname))) {
    const body = lora(+m[1]);
    res.writeHead(200, {
      "content-type": "application/octet-stream",
      "content-length": body.length,
    });
    return setTimeout(() => res.end(body), 4000);
  }
  if ((m = /^\/key\/([\w-]+)\/([^/]+)\/(\d+)\.(\w+)$/.exec(url.pathname))) {
    const video = m[4] === "mp4",
      still = m[2].includes("anim=false");
    setTimeout(
      () =>
        video && !still
          ? file(req, res, `${dir}/pics/${m[1]}.mp4`, "video/mp4")
          : file(req, res, `${dir}/pics/${m[1]}${video ? ".mp4" : ""}.jpg`, "image/jpeg"),
      60 + r(+m[3], 240),
    );
    return;
  }
  res.writeHead(404).end();
}
// Redlib
const RS = "https://redlib.example",
  subs = ["analog", "EarthPorn", "itookapicture", "StableDiffusion", "birdphotography"],
  people = ["heronwatcher", "saltbush", "paperlantern", "quietridge"];
const titles = [
  "Between storms, first light",
  "The old boathouse this morning",
  "Two frames from the headland",
  "Slow water, long exposure",
  "First roll back from the lab",
  "A quiet harbour before the ferries",
  "My workflow for soft light",
  "Morning tea by the window",
  "Dunes after the wind dropped",
  "The ridge line at dusk",
];
const post = (i, sub) => {
  const id = "p" + i.toString(36),
    s = sub ?? subs[r(i, 5)],
    kind = i % 13 === 12 ? "text" : i % 7 === 5 ? "video" : i % 5 === 2 ? "gallery" : "image";
  const [w, h] = sizes[r(i * 3, 6)],
    pic = (k) =>
      i % 9 === 4 && kind === "image"
        ? `/img/${i % 2 ? "tea" : "mug"}-${i}.png`
        : `/preview/pre/${names[r(i * 5 + k, 16)]}z${sizes[r(i + k, 6)].join("x")}z${i}k${k}.jpeg?width=${sizes[r(i + k, 6)][0]}&format=pjpg&auto=webp&s=ab${i}`;
  return {
    i,
    id,
    sub: s,
    title: `${titles[r(i, 10)]} (${i})`,
    author: people[r(i, 4)],
    kind,
    media:
      kind === "gallery"
        ? Array.from({ length: 2 + (i % 4) }, (_, k) => pic(k))
        : kind === "image"
          ? [pic(0)]
          : [],
    date: new Date(Date.UTC(2026, 11, 24) - i * 2.1e6),
    nsfw: i % 23 === 7,
    spoiler: i % 19 === 8,
    clip: clips[i % 3],
  };
};
const link = (p) => `/r/${p.sub}/comments/${p.id}/post/`;
const body = (p) =>
  p.kind === "text"
    ? `<div class="md"><p>I shot these over three mornings and the <strong>light</strong> only held on the last one.</p><p>Settings and notes below. More at <a href="https://example.com/notes">my notes</a>.</p><ul><li>Tripod at ankle height</li><li>Half a second at f/11</li></ul></div>`
    : p.kind === "video"
      ? `<video controls preload="metadata" poster="${RS}/preview/pre/clipz${p.clip.join("x")}z${p.i}.jpg?s=a" width="100%"><source src="${RS}/vid/clip${p.i}/CMAF/720.mp4" type="video/mp4" /></video><br/>`
      : p.media
          .map((m) => `<a href="${RS}${m}"><img src="${RS}${m}" width="100%" /></a><br/>`)
          .join("\n");
const item = (p) =>
  `<item><title>${p.title}</title><link>${RS}${link(p)}</link><description></description><author>${p.author}</author><guid>${RS}${link(p)}</guid><pubDate>${p.date.toUTCString().replace("GMT", "+0000")}</pubDate><content:encoded><![CDATA[${body(p)}]]></content:encoded></item>`;
const rss = (res, items) => (
  res.writeHead(200, { "content-type": "application/rss+xml" }),
  res.end(
    `<?xml version="1.0" encoding="utf-8"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>x</title>${items.join("")}</channel></rss>`,
  )
);
const html = (res, text) => (res.writeHead(200, { "content-type": "text/html" }), res.end(text));
const card = (p) =>
  `<div class="post" id="${p.id}"><h2 class="post_title">${p.i % 4 === 0 ? '<a class="post_flair"><span>Photo</span></a>' : ""}<a href="${link(p)}">${p.title}</a>${p.nsfw ? '<small class="nsfw">NSFW</small>' : ""}${p.spoiler ? '<small class="spoiler">Spoiler</small>' : ""}</h2><div class="post_score" title="${r(p.i, 9000)}">x</div>${p.kind === "video" ? `<video class="post_media_video" width="${p.clip[0]}" height="${p.clip[1]}"></video>` : ""}<a class="post_comments" title="${3 + (p.i % 40)} comments">x</a></div>`;
const comment = (n, author, text, op, replies = "") =>
  `<div class="comment"><div class="comment_left"><p class="comment_score" title="${40 - n * 3}">x</p></div><details class="comment_right" open><summary class="comment_data"><a class="comment_author ${op ? "op" : ""}" href="/user/${author}">u/${author}</a><a class="created" title="Dec ${10 + n} 2026, 08:15:00 UTC">x</a></summary><div class="comment_body"><div class="md"><p>${text}</p></div></div><blockquote class="replies">${replies}</blockquote></details></div>`;
function redlib(req, res, url) {
  const path = url.pathname,
    q = url.searchParams;
  let m;
  if ((m = /\/s\/(\w+)$/.exec(path))) return res.writeHead(302, { location: link(post(3)) }).end();
  if (path.startsWith("/hls/")) {
    const f = path.split("/").pop();
    return file(
      req,
      res,
      `${dir}/hls/${f}`,
      f.endsWith("m3u8") ? "application/vnd.apple.mpegurl" : "video/mp4",
    );
  }
  if ((m = /^\/vid\/clip(\d+)\//.exec(path)))
    return file(req, res, `${dir}/pics/clouds-${post(+m[1]).clip.join("x")}.mp4`, "video/mp4");
  if ((m = /^\/preview\/pre\/clipz(\w+)z\d+\.jpg/.exec(path)))
    return file(req, res, `${dir}/pics/clouds-${m[1]}.mp4.jpg`, "image/jpeg");
  if ((m = /^\/img\/(tea|mug)-\d+\.png/.exec(path)))
    return (res.writeHead(200, { "content-type": "image/png" }), res.end(png[m[1]]));
  if ((m = /^\/(?:preview\/pre|img)\/([a-y]+)z(\d+x\d+)z/.exec(path)))
    return setTimeout(
      () => file(req, res, `${dir}/pics/${m[1]}-${m[2]}.jpg`, "image/jpeg"),
      60 + r(path.length * 97, 200),
    );
  if (path.startsWith("/user/hidden"))
    return path.endsWith(".rss") ? rss(res, []) : html(res, "<html></html>");
  if ((m = /comments\/p(\w+?)(\.rss|\/|$)/.exec(path))) {
    const p = post(parseInt(m[1], 36));
    if (path.endsWith(".rss")) return rss(res, [item(p)]);
    return html(
      res,
      card(p).replace(` id="${p.id}"`, "") +
        comment(
          1,
          "saltbush",
          "The light on its edge is wonderful.",
          false,
          comment(2, p.author, "Thank you! It lasted about four minutes.", true),
        ) +
        comment(3, "quietridge", "What film stock is this?", false) +
        comment(
          4,
          p.author,
          "Prompt: a quiet harbour at dawn, long exposure, muted colour<br>Steps: 24, Seed: 4242, Model: flux1-dev",
          true,
        ),
    );
  }
  const sub = /^\/r\/([\w+]+)/.exec(path)?.[1]?.split("+"),
    named = sub && !["popular", "all"].includes(sub[0]) ? sub : null,
    user = /^\/user\/(\w+)/.exec(path)?.[1];
  if (q.get("type") === "communities")
    return html(
      res,
      subs
        .filter(
          (s) => s.toLowerCase().includes((q.get("q") ?? "").toLowerCase().slice(0, 4)) || true,
        )
        .map(
          (s, i) =>
            `<a class="search_subreddit" href="/r/${s}"><p><span class="search_subreddit_name">r/${s}</span><span class="search_subreddit_members" title="${(i + 1) * 24000} Members">x</span></p><p class="search_subreddit_description">Photographs by members of ${s}.</p></a>`,
        )
        .join(""),
    );
  if (user && path.includes("/comments"))
    return html(
      res,
      `<div id="posts">${[1, 2, 3].map((n) => `<div class="comment user-comment"><div class="comment_left"><p class="comment_score" title="${n * 12}">x</p></div><details class="comment_right" open><summary class="comment_data"><a class="comment_link" href="${link(post(n))}#c1">${post(n).title}</a><a class="created" title="Dec ${10 + n} 2026, 08:15:00 UTC">x</a></summary><p class="comment_body"><div class="md"><p>The colour in the shadows is lovely.</p></div></p></details></div>`).join("")}</div>`,
    );
  const start = q.get("after") ? parseInt(q.get("after").slice(4), 36) + 1 : 0,
    sorted = /\/(new|top|rising|controversial)/.exec(path)?.[1],
    off = sorted ? sorted.length * 1000 : 0;
  let all = [],
    i = Math.max(start, off);
  const text = q.get("q")?.toLowerCase();
  for (; all.length < 25 && i < off + 400; i++) {
    const p = post(i, named ? named[i % named.length] : undefined);
    if (user && p.author !== user) continue;
    if (text && !p.title.toLowerCase().includes(text)) continue;
    all.push(p);
  }
  if (path.endsWith(".rss")) return rss(res, all.map(item));
  const about =
    named?.length === 1
      ? `<div id="sub_meta"><p id="sub_name">r/${named[0]}</p><p id="sub_description">Photographs by members of ${named[0]}, one a day each.</p><div id="sub_details"><label>Members</label><div title="240000">x</div></div></div>`
      : user
        ? `<aside><div class="panel" id="user"><p id="user_name">u/${user}</p><div id="user_description">Out before sunrise most days.</div><div id="user_details"><label>Karma</label><label>Created</label><div>48,213</div><div>Mar 02 '19</div></div></div></aside>`
        : "";
  return html(
    res,
    `<div id="posts">${all.map(card).join("")}</div>${about}${i < off + 400 ? `<a accesskey="N" href="?after=t3_${all.at(-1)?.id}">NEXT</a>` : ""}`,
  );
}
const log = process.env.LOG ? (req) => console.log(req.method, req.url) : () => {};
createServer((req, res) => {
  log(req);
  const url = new URL(req.url, "http://x");
  let b = "";
  req
    .on("data", (d) => (b += d))
    .on("end", () => {
      try {
        url.pathname.startsWith("/civitai/api")
          ? civitai(url.pathname.slice(12), url.searchParams, res, b ? JSON.parse(b) : null)
          : redlib(req, res, url);
      } catch (e) {
        console.error(req.url, e);
        res.writeHead(500).end();
      }
    });
}).listen(P, "127.0.0.1");
tls({ key: readFileSync(`${dir}/key.pem`), cert: readFileSync(`${dir}/cert.pem`) }, (req, res) => {
  log(req);
  try {
    media(req, res, new URL(req.url, S));
  } catch (e) {
    console.error(req.url, e);
    res.writeHead(500).end();
  }
}).listen(P + 1, "127.0.0.1");
console.log("origin", P);
