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

export function redlibPostId(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9]{1,16}$/.test(value);
}
