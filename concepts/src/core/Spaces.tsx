import { createContext, Suspense, use, useState } from "react";

import { Pager, State } from "@/kit";

import type { Host, StudioPlugin } from "./plugin";
import { createRegistry, RegistryContext, renderContribution } from "./registry";

const HostContext = createContext<Host | null>(null);

/** The host API inside spaces: the shared composer prompt and space navigation. */
export function useHost() {
  const host = use(HostContext);
  if (!host) throw new Error("useHost needs Spaces");
  return host;
}

type SpacesProps = {
  /** The space shown first. */
  initial: string;
  plugins: StudioPlugin[];
};

/** The app's top level: every enabled plugin's spaces in one Pager, in contribution order. */
export function Spaces({ initial, plugins }: SpacesProps) {
  const [registry] = useState(() => createRegistry(plugins));
  const find = (id: string) =>
    Math.max(
      0,
      registry.spaces.findIndex((space) => space.id === id),
    );
  const [index, setIndex] = useState(() => find(initial));
  const [prompt, setPrompt] = useState("");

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
        {renderContribution(space)}
      </Suspense>
    ),
    id: space.id,
    title: space.title,
  }));

  return (
    <RegistryContext value={registry}>
      <HostContext value={{ go: (id) => setIndex(find(id)), prompt, setPrompt }}>
        <Pager index={index} label="Spaces" onIndexChange={setIndex} spaces={spaces} />
      </HostContext>
    </RegistryContext>
  );
}
