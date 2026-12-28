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
  storyboard: "Storyboard",
  upload: "Upload",
};
export const originName = (origin: string) => ORIGINS[origin] ?? origin;
/** Where an item or job came from: a trail's steps and a storyboard's stills are named by where they were made, whoever asked. */
export const originOf = (x: { origin: string; originRef?: string }) => {
  const made = x.originRef?.match(/^(trail|storyboard):/)?.[1];
  return originName(made ? made.replace("trail", "iterate") : x.origin);
};
