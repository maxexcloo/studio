import { lazyLoaded } from "../../ui/lazyLoaded";

/**
 * Settings with its title and first section, Account, loaded together. The Actions menu preloads
 * them as it opens, so Settings shows at once rather than after React's delayed reveal of
 * suspended content.
 */
export const [SettingsPage, preloadPage] = lazyLoaded(() =>
  import("./SettingsPage").then(async (module) => {
    await module.preloadAccount();
    return module.SettingsPage;
  }),
);
export const [SettingsTitle, preloadTitle] = lazyLoaded(() =>
  import("./SettingsNavigation").then((module) => module.SettingsTitle),
);

export function preloadSettings() {
  void preloadPage();
  void preloadTitle();
}
