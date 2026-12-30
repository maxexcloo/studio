import type { PluginAppSetting } from "../../api/types.gen";

/** Why Administration can't change a setting: its variable or a read-only file sets it. */
export const lockReason = (
  s: Pick<PluginAppSetting, "envVar" | "source" | "writable"> | undefined,
) =>
  s?.source === "env"
    ? `Set by ${s.envVar}`
    : s?.source === "file" && !s.writable
      ? "Set in read-only studio.yaml"
      : undefined;
