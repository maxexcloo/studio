import { createContext, Suspense, use, useState } from "react";

import { Pager, setParams, State, useRoute } from "@/kit";

import type { Host, StudioPlugin } from "./plugin";
import { createRegistry, RegistryContext, renderSection } from "./registry";

const HostContext = createContext<Host | null>(null);
const ComposerSlots = createContext<Set<HTMLTextAreaElement> | null>(null);
const SpaceContext = createContext<string | null>(null);
const DraftsContext = createContext<Record<string, string>>({});

/** The composer draft of the space this component renders in, and its setter. */
export function useDraft() {
  const space = use(SpaceContext);
  const drafts = use(DraftsContext);
  const { setPrompt } = useHost();
  if (!space) throw new Error("useDraft needs Spaces");
  return [drafts[space] ?? "", (prompt: string) => setPrompt(prompt, space)] as const;
}

/** The host API inside spaces: the shared composer, space navigation and plugin toggles. */
export function useHost() {
  const host = use(HostContext);
  if (!host) throw new Error("useHost needs Spaces");
  return host;
}

/** Where a Composer registers its input, so `focusComposer` can find the visible one. */
export function useComposerSlots() {
  const slots = use(ComposerSlots);
  if (!slots) throw new Error("useComposerSlots needs Spaces");
  return slots;
}

type SpacesProps = {
  /** The space shown first, until the URL names one (`?space=`). */
  initial: string;
  /** Plugins that start switched off; they can be turned on in Settings › Plugins. */
  off?: string[];
  plugins: StudioPlugin[];
};

/**
 * The app's top level: every enabled plugin's spaces in one Pager, in contribution order.
 * The current space is kept by id in the URL, so turning plugins on or off never moves you
 * and a reload or app launch comes back to it.
 */
export function Spaces({ initial, off = [], plugins }: SpacesProps) {
  const [disabled, setDisabled] = useState<ReadonlySet<string>>(() => new Set(off));
  const current = useRoute().params.get("space") ?? initial;
  const setCurrent = (space: string) => setParams({ space });
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [composers] = useState(() => new Set<HTMLTextAreaElement>());

  const registry = createRegistry(plugins.filter((plugin) => !disabled.has(plugin.id)));
  const index = Math.max(
    0,
    registry.spaces.findIndex((space) => space.id === current),
  );

  const host: Host = {
    focusComposer: () => {
      for (const input of composers) {
        if (!input.closest("[inert]")) input.focus();
      }
    },
    go: setCurrent,
    plugins: plugins.map(({ description, id, title }) => ({
      description,
      enabled: !disabled.has(id),
      id,
      title,
    })),
    prompt: drafts[current] ?? "",
    setPluginEnabled: (id, enabled) => {
      const next = new Set(disabled);
      if (enabled) next.delete(id);
      else next.add(id);
      setDisabled(next);
    },
    setPrompt: (prompt, spaceId = current) => setDrafts({ ...drafts, [spaceId]: prompt }),
  };

  const spaces = registry.spaces.map((space) => ({
    content: (
      <Suspense
        fallback={
          <State
            description="Loading this space for the first time; it opens instantly from now on."
            kind="loading"
            title={`Opening ${space.title}`}
          />
        }
      >
        <SpaceContext value={space.id}>{renderSection(space)}</SpaceContext>
      </Suspense>
    ),
    id: space.id,
    title: space.title,
  }));

  return (
    <RegistryContext value={registry}>
      <HostContext value={host}>
        <DraftsContext value={drafts}>
          <ComposerSlots value={composers}>
            <Pager
              index={index}
              label="Spaces"
              onIndexChange={(next) => setCurrent(registry.spaces[next]?.id ?? current)}
              spaces={spaces}
            />
          </ComposerSlots>
        </DraftsContext>
      </HostContext>
    </RegistryContext>
  );
}
