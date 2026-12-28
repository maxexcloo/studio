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
type From = { origin: string; originRef?: string; originDetail?: string };
/** What Fix This repaired, as the composer's origin detail names it ("" where the person named nothing); undefined for anything else. */
export const faultOf = (x: From) =>
  x.origin === "composer"
    ? x.originDetail?.match(/^Fix This(?: · (.*))?$/s)?.map((s) => s ?? "")[1]
    : undefined;
/** What names where in its origin an item or job came from: a chat's title, a site, or the fault Fix This repaired. */
export const originDetailOf = (x: From) => faultOf(x) ?? x.originDetail;
/** Where an item or job came from: Fix This's repairs, a trail's steps and a storyboard's stills are named by where they were made, whoever asked. */
export const originOf = (x: From) => {
  if (faultOf(x) !== undefined) return "Fix This";
  const made = x.originRef?.match(/^(trail|storyboard):/)?.[1];
  return originName(made ? made.replace("trail", "iterate") : x.origin);
};
