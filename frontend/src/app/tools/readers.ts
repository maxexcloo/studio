// How a plugin has its tools' answers read in a chat: `features/<id>/tool-cards.ts` declares it, the
// shell names each plugin's (`features/shell/slots.tsx`), and Chat asks here, so neither imports the
// other. A plugin's is loaded only while it is on, or once a chat holds a call of a tool Studio no
// longer offers.
import { createSignal } from "solid-js";

import type { ToolInfo, ToolResolvers } from "./words";

/** A record a call's answer opens, by its name. */
export type ToolLink = { label: string; href: string };
/** A call: the tool's name, what it was asked, and what it answered. */
export type ToolCall = {
  name: string;
  args: Record<string, unknown>;
  value: unknown;
  resolve: ToolResolvers;
};
/** What a tool's answer reads as; one that leaves out `info`, or whose `info` gives nothing, reads as any other tool's does. */
export type ToolReader = {
  info?: (call: ToolCall) => ToolInfo | undefined;
  links?: (value: Record<string, unknown>, name: string) => ToolLink[];
};
/** Every tool of a plugin's, by name. */
export type ToolReaders = Record<string, ToolReader>;
type Loaders = Record<string, () => Promise<{ default: ToolReaders }>>;

let loaders: Loaders = {};
export const fillToolReaders = (plugins: Loaders) => void (loaders = plugins);

const [loaded, setLoaded] = createSignal<Record<string, ToolReader & { plugin: string }>>({});
/** How a plugin's tool is read, and whose it is; undefined for one of Studio's own, or not loaded. */
export const toolReader = (name: string) => loaded()[name];

/** Loads how the tools of these plugins read, or of every plugin. */
export async function loadToolReaders(plugins = Object.keys(loaders)) {
  await Promise.all(
    plugins.map(async (plugin) => {
      // Without it a card reads as any other tool's.
      const read = await loaders[plugin]?.().catch(() => undefined);
      if (!read) return;
      const own = Object.entries(read.default).map(([name, reader]) => [
        name,
        { ...reader, plugin },
      ]);
      setLoaded((was) => ({ ...was, ...Object.fromEntries(own) }));
    }),
  );
}
