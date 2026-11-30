export interface RedlibFeed {
  id: string;
  name: string;
  path: string;
}

export const maxRedlibFeeds = 30;

export function isRedlibFeedPath(path: unknown): path is string {
  return (
    typeof path === "string" &&
    path.length <= 7000 &&
    /^\/r\/[a-z0-9_]{2,21}(?:\+[a-z0-9_]{2,21})*$/i.test(path)
  );
}

export function redlibFeedPath(link: string) {
  if (!URL.canParse(link)) return;
  const { protocol, pathname } = new URL(link);
  const path = pathname.replace(/\/$/, "");
  if (["http:", "https:"].includes(protocol) && isRedlibFeedPath(path)) return path.toLowerCase();
}

export function redlibMultiListName(link: string, origin?: string) {
  if (!origin || !URL.canParse(link)) return;
  const url = new URL(link);
  if (url.origin !== origin || url.username || url.password) return;
  const name = url.pathname.match(/^\/([a-z0-9_-]{1,128})\/?$/i)?.[1];
  if (name && name.toLowerCase() !== "health") return name;
}

export function redlibPagePath(value: unknown) {
  if (
    typeof value !== "string" ||
    value.length > 8192 ||
    !value.startsWith("/") ||
    value.startsWith("//")
  )
    return;
  const origin = "https://redlib.invalid";
  if (!URL.canParse(value, origin)) return;
  const page = new URL(value, origin);
  if (page.origin === origin) return page.pathname + page.search + page.hash;
}

export function redlibPostId(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9]{1,16}$/.test(value);
}
