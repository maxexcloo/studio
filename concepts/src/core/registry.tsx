import { type ComponentType, createContext, lazy, type LazyExoticComponent, use } from "react";

import type { MediaItem } from "@/media/catalogue";

import type {
  ComposerToolContribution,
  Host,
  ItemActionContribution,
  SettingsContribution,
  SpaceContribution,
  StudioPlugin,
} from "./plugin";

export type Registry = {
  composerTools: ComposerToolContribution[];
  itemActions: ItemActionContribution[];
  settings: SettingsContribution[];
  spaces: SpaceContribution[];
};

const byOrder = <T extends { order: number }>(items: T[]) =>
  items.toSorted((a, b) => a.order - b.order);

/** Flattens enabled plugins into ordered contribution lists. */
export function createRegistry(plugins: StudioPlugin[]): Registry {
  return {
    composerTools: byOrder(plugins.flatMap((plugin) => plugin.composerTools ?? [])),
    itemActions: byOrder(plugins.flatMap((plugin) => plugin.itemActions ?? [])),
    settings: byOrder(plugins.flatMap((plugin) => plugin.settings ?? [])),
    spaces: byOrder(plugins.flatMap((plugin) => plugin.spaces ?? [])),
  };
}

export const RegistryContext = createContext<Registry | null>(null);

export function useRegistry() {
  const registry = use(RegistryContext);
  if (!registry) throw new Error("useRegistry needs a RegistryContext provider");
  return registry;
}

const components = new WeakMap<
  SpaceContribution["component"],
  LazyExoticComponent<ComponentType>
>();

/** Renders a lazily imported contribution; one stable component per loader, so it never reloads. */
export function renderContribution({
  component: load,
}: {
  component: SpaceContribution["component"];
}) {
  let Component = components.get(load);
  if (!Component) {
    Component = lazy(load);
    components.set(load, Component);
  }
  return <Component />;
}

export async function runItemAction(action: ItemActionContribution, item: MediaItem, host: Host) {
  const { default: run } = await action.run();
  run(item, host);
}
