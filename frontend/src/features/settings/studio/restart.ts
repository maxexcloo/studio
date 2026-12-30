import type { PluginAppSetting } from "../../../api/types.gen";
import { confirmAction } from "../../../ui/dialogs/dialogs";

/** The address Studio moves to once it restarts, when that isn't the one it is open at. */
export const movesTo = (settings: PluginAppSetting[] | null | undefined) => {
  const address = settings?.find((s) => s.key === "server.public-url" && s.restart)?.value;
  return typeof address === "string" && address && address.replace(/\/+$/, "") !== location.origin
    ? address
    : undefined;
};

/** Asks before Studio restarts, saying where to open it next if its address changes. */
export const confirmRestart = (
  settings: PluginAppSetting[] | null | undefined,
  run: () => void,
) => {
  const address = movesTo(settings);
  confirmAction({
    title: "Restart Studio",
    action: "Restart",
    body: address
      ? `Studio moves to ${address}. Check it opens there first: once restarted, Studio refuses changes made from ${location.origin}.`
      : "Studio is back in a few seconds with the changed settings. Unfinished work then resumes.",
    run,
  });
};
