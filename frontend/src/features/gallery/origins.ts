/** Origin values as Studio names them, for the Origin filter and run cards. */
const ORIGINS: Record<string, string> = {
  chat: "Chat",
  civitai: "Civitai",
  compare: "Compare",
  composer: "Composer",
  dream: "Dream",
  import: "Import",
  iterate: "Iterate",
  mcp: "MCP",
  reddit: "Reddit",
  share: "Share",
  upload: "Upload",
};
export const originName = (origin: string) => ORIGINS[origin] ?? origin;
/** Where an item or job came from: a trail's steps are the composer's, made on Iterate. */
export const originOf = (x: { origin: string; originRef?: string }) =>
  originName(x.originRef?.startsWith("trail:") ? "iterate" : x.origin);
