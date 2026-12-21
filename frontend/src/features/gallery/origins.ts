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
