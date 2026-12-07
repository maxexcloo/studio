import { lazyLoaded } from "../../ui/lazyLoaded";

/**
 * Settings with its first section, Account, loaded together. The Actions menu preloads
 * it as it opens, so Settings shows at once rather than after React's delayed reveal of
 * suspended content.
 */
export const [SettingsPage, preloadSettings] = lazyLoaded(() =>
  import("./SettingsPage").then(async (module) => {
    await module.preloadAccount();
    return module.SettingsPage;
  }),
);
