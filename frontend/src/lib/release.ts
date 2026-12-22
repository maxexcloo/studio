export const REPOSITORY = "https://github.com/maxexcloo/studio";

/** The tag and commit of a build's version, "2026.12.4.44 (abc1234)"; nothing for a local build's "dev". */
export function release(version = "") {
  const [, tag, commit] = /^(\S+) \((\w+)\)$/.exec(version) ?? [];
  return tag && commit ? { tag, commit } : undefined;
}

/** A release's notes; tags carry no "v". */
export const releaseNotes = (tag: string) => `${REPOSITORY}/releases/tag/${tag}`;
