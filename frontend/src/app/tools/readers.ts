// How a plugin has its tools' answers read in a chat: `features/<id>/tool-cards.ts` declares it, the
// shell names each plugin's (`features/shell/slots.tsx`), and Chat asks here, so neither imports the
// other. Every plugin's loads with Chat's screen, on or off, as an old chat may hold calls of one since
// turned off, whose words must not change as they show. A plugin that gives the assistant a tool
// fails `npm run check` until it has a file that says how each reads, or is `Plain`.
import { createSignal } from "solid-js";

import type { PluginTools } from "../../api/types.gen";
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
/** Tools by name; `{}` for one that reads as any other tool's does. */
export type ToolReaders = Record<string, ToolReader>;
/** Every tool of a plugin's, and no other. */
export type PluginReaders<Id extends keyof PluginTools> = Record<PluginTools[Id], ToolReader>;
/** Chat, which reads its own, and plugins whose answers read as whatever they hold. */
type Plain = "chat" | "cloud" | "mcp" | "push" | "shares";
type Loaders = {
  [Id in Exclude<keyof PluginTools, Plain>]: () => Promise<{ default: PluginReaders<Id> }>;
};

let loaders: Partial<Loaders> = {};
export const fillToolReaders = (plugins: Loaders) => void (loaders = plugins);

const [loaded, setLoaded] = createSignal<Record<string, ToolReader & { plugin: string }>>({});
/** How a plugin's tool is read, and whose it is; undefined for one of Studio's own, or not loaded. */
export const toolReader = (name: string) => loaded()[name];

/** Loads how every plugin's tools read. */
export async function loadToolReaders() {
  await Promise.all(
    Object.entries(loaders).map(async ([plugin, load]) => {
      // Without it a card reads as any other tool's.
      const read = await load().catch(() => undefined);
      if (!read) return;
      const own = Object.entries<ToolReader>(read.default).map(([name, reader]) => [
        name,
        { ...reader, plugin },
      ]);
      setLoaded((was) => ({ ...was, ...Object.fromEntries(own) }));
    }),
  );
}
