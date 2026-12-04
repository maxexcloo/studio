import { imageMimes } from "../../shared/media.ts";
import type { McpLink } from "../persistence/mcp-ownership.ts";
import { outputIndex, terminal } from "./job-tracking.ts";
import { mcpOutputPath } from "./media-output.ts";
import type { McpMedia } from "./media.ts";

type PublicItem = {
  id: string;
  jobId: string;
  index?: number;
  number?: number;
  status: string;
  type: "image" | "video";
  url?: string;
  title?: string;
  caption?: string;
  resultMetadata?: { title?: string };
  resultSet?: { id: string; title?: string };
};
type PublicComparison = {
  title?: string;
  variants?: { jobId?: string; label: string; item: PublicItem }[];
};
type ResultFigure = { type: PublicItem["type"]; caption: string; src: string; preview?: string };
type ResultsPage = { title: string; items: ResultFigure[]; running: boolean; studio: string };

const maxPageResults = 100;

const htmlEntities: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
const escapeHtml = (value: unknown) =>
  String(value).replace(/[&<>"']/g, (character) => htmlEntities[character]);
/**
 * UploadLink's page: the photo picker (with a refusal's `message` above it while the link is
 * open), or `message` alone once it is closed. Without script, so its CSP allows none.
 */
export function uploadPage({ message = "", open = true } = {}) {
  const form = open
    ? `<form method="post" enctype="multipart/form-data"><input type="file" name="image" accept="${imageMimes.join(",")}" required><button>Upload</button></form>`
    : "";
  return resultPage(
    "Upload Photo",
    `${message ? `<p>${escapeHtml(message)}</p>` : open ? "<p>Choose or take the photo for your chat.</p>" : ""}${form}`,
    "body{font-size:1.1rem}form{display:grid;gap:1rem;max-width:30rem}input,button{font:inherit}button{padding:.8rem;border-radius:.5rem}",
  );
}

/**
 * A page titled `title` (in its tab and heading), with `css` beside the shared style; the static
 * CSP allows inline style and no script.
 */
export const resultPage = (title: string, body: string, css = "", head = "") =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer"><title>${escapeHtml(title)}</title>${head}<style>body{font-family:system-ui,sans-serif;margin:1.5rem;color-scheme:light dark}${css}</style></head><body><h1>${escapeHtml(title)}</h1>${body}</body></html>`;

/**
 * A result link's public page: its results' media, or a note that it is
 * still running, which refreshes the page, and Open in Studio for a signed-in viewer.
 */
function resultsPage({ title, items, running, studio }: ResultsPage) {
  const figure = ({ type, caption, src, preview }: ResultFigure) =>
    `<figure>${
      type === "video"
        ? `<video src="${escapeHtml(src)}" controls playsinline preload="metadata"></video>`
        : `<a href="${escapeHtml(src)}"><img src="${escapeHtml(preview)}" alt="${escapeHtml(caption)}" loading="lazy"></a>`
    }${caption ? `<figcaption>${escapeHtml(caption)}</figcaption>` : ""}</figure>`;
  const image = items.find((item) => item.preview)?.preview;
  return resultPage(
    title,
    `${running ? "<p>Still generating. The page refreshes until it finishes.</p>" : ""}<main${items.length === 1 ? ' class="one"' : ""}>${items.map(figure).join("")}</main><p><a href="${escapeHtml(studio)}">Open in Studio</a></p>`,
    "main{display:grid;gap:1rem;grid-template-columns:repeat(auto-fill,minmax(min(100%,18rem),1fr))}figure{margin:0}img,video{display:block;width:100%;height:auto;border-radius:.25rem}main.one{grid-template-columns:1fr}main.one img,main.one video{max-height:80vh;object-fit:contain}figcaption{margin-top:.25rem}",
    `<meta property="og:title" content="${escapeHtml(title)}">${image ? `<meta property="og:image" content="${escapeHtml(image)}">` : ""}${running ? '<meta http-equiv="refresh" content="10">' : ""}`,
  );
}

/**
 * What a page, group or comparison link shows without sign-in (resultsPage): its owner's
 * finished results, each read as the owner (`credential`) and rechecked here, at most
 * `maxPageResults`, and whether more are still `running`; a link with nothing left throws.
 */
export async function publicResultPage(
  media: McpMedia,
  claims: Omit<McpLink, "audience">,
  credential?: { internal: boolean },
): Promise<string> {
  const { owner } = claims;
  const get = (route: string) => media.request("GET", route, undefined, owner, { credential });
  const owned = (item?: PublicItem): item is PublicItem =>
    item?.status === "done" &&
    typeof item.jobId === "string" &&
    mcpOutputPath(item.url) &&
    media.rows.jobOwner(item.jobId) === owner;
  const caption = (item: PublicItem) =>
    [item.number && `#${item.number}`, item.resultMetadata?.title || item.title]
      .filter(Boolean)
      .join(" · ");
  let items: PublicItem[] = [];
  let title = "";
  let running = false;
  if (claims.comparison) {
    const { variants = [], title: comparisonTitle }: PublicComparison = await get(
      `/api/comparisons/${encodeURIComponent(claims.comparison)}`,
    );
    // A comparison made in Studio holds the account's own jobs, which its owner here takes.
    for (const { jobId } of variants)
      if (typeof jobId === "string" && media.rows.jobOwner(jobId) === undefined)
        media.rows.setJobOwner(jobId, owner);
    items = variants
      .filter(({ item }) => owned(item))
      .map(({ label, item }) => ({ ...item, caption: label }));
    title = comparisonTitle || "Comparison";
  } else if (claims.gallery) {
    const { kind, chat, turn, set } = claims.gallery;
    const params = new URLSearchParams({
      type: kind,
      includeFailed: "0",
      limit: String(maxPageResults),
    });
    for (const [key, value] of Object.entries({ chat, turn, set }))
      if (value) params.set(key, value);
    const listed: PublicItem[] = (await get(`/api/gallery?${params}`)).items || [];
    items = listed.filter(owned);
    running = listed.some((item) => item.status === "pending");
    title =
      (set && listed.find((item) => item.resultSet?.id === set)?.resultSet?.title) ||
      `${chat ? "Chat " : ""}${kind === "video" ? "Videos" : "Images"}`;
  } else {
    const jobIds = claims.all
      ? media.rows.latestRefs(claims.scope!, maxPageResults).map(({ jobId }) => jobId)
      : [claims.jobId!];
    for (const jobId of jobIds.filter((id) => media.rows.jobOwner(id) === owner)) {
      const { items: listed }: { items?: PublicItem[] } = await get(
        `/api/gallery/jobs/${encodeURIComponent(jobId)}`,
      );
      items.push(
        ...(listed || []).filter(
          (item) =>
            owned(item) && (claims.index === undefined || outputIndex(item) === claims.index),
        ),
      );
    }
    items = items.slice(-maxPageResults);
    if (!items.length && !claims.all) {
      const job = await media.job(owner, claims.jobId!, 0, { credential });
      running = !terminal.has(job.status);
    }
  }
  if (!items.length && !running) throw new Error("Result not found.");
  const titles = new Set(items.map((item) => item.resultMetadata?.title || item.title || ""));
  return resultsPage({
    title: title || (titles.size === 1 && [...titles][0]) || "Result",
    running,
    studio: await media.studioUrl(claims).catch(() => media.publicUrl),
    items: items.map((item) => {
      const src = media.url(owner, item.jobId, outputIndex(item));
      return {
        type: item.type,
        caption: item.caption ?? caption(item),
        src,
        ...(item.type === "video" ? {} : { preview: `${src}.jpg` }),
      };
    }),
  });
}
