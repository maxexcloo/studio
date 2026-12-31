import { createEffect, createSignal, For, lazy, Loading, Show, untrack } from "solid-js";

import { api } from "../../../api/client";
import type { AgentDownload, MediaAIResource } from "../../../api/types.gen";
import {
  offerDownloads,
  offered,
  reading,
  setOffered,
  setReading,
  type Used,
  type Wanted,
} from "../../../app/openers/project-downloads";
import { hasPlugin, useMe } from "../../../queries/account/settings";
import { queryClient, reportError } from "../../../queries/client/client";
import { EachOpening, type Opening } from "../../../ui/layers/opening";
import { toast } from "../../../ui/notices/toast";
import { civitaiQueries } from "../../civitai/cache";
import { useInstalls } from "../../civitai/civitai-actions";
import { useMine } from "../../civitai/civitai-mine";
import { cloneLoras } from "../../civitai/clone-plan";
import { wantedFrom } from "../../civitai/project-wants";

const AddFile = lazy(() => import("./downloads").then((m) => ({ default: m.AddFile })));

/**
 * What a project's new pick needs and this Studio lacks, one dialog each: Install downloads that one
 * and Skip leaves it out, and closing one leaves out the rest. Mounted once by the shell, so it
 * outlives the menu that opened it.
 */
export const ProjectDownloads = () => (
  <Loading fallback={null}>
    <Show when={reading()} keyed>
      {(of) => <Matching {...of} />}
    </Show>
    <EachOpening of={offered()} onClose={() => setOffered(undefined)}>
      {(of, opening) => <Offers {...of} opening={opening} />}
    </EachOpening>
  </Loading>
);

/**
 * Matches what Reddit's posts say they used to what is here, then offers the rest: found on Civitai
 * by their files' hashes, else searched for by name.
 */
function Matching(props: { project: { id: number; name: string }; used: Used }) {
  const me = useMe();
  const installs = useInstalls();
  const mine = useMine();
  const made = async (resources: MediaAIResource[], civitai: boolean) => {
    const hashes = resources.flatMap((r) => r.hash || []);
    const used =
      civitai && hashes.length
        ? await queryClient.fetchQuery(civitaiQueries.resources([], hashes)).then(
            (r) => r.items ?? [],
            () => [],
          )
        : [];
    return {
      loras: cloneLoras({ resources }, used, untrack(mine.loras)),
      used: used.filter((u) => !untrack(() => mine.serving(u.modelId))),
    };
  };
  let started = false;
  createEffect(
    () => ({ civitai: hasPlugin(me, "civitai"), ready: installs() && mine.settled() }),
    ({ civitai, ready }) => {
      if (!ready || started) return;
      started = true;
      void (async () => {
        const items = await Promise.all((await props.used()).map((r) => made(r, civitai)));
        setReading(undefined);
        offerDownloads(
          props.project,
          wantedFrom(items, "reddit", (base) => !!mine.takers(base).length),
        );
      })().catch(() => setReading(undefined));
    },
  );
  return null;
}

function Offers(props: {
  project: { id: number; name: string };
  wanted: Wanted[];
  opening: Opening;
}) {
  const [at, setAt] = createSignal(0);
  const next = () => {
    if (at() + 1 < props.wanted.length) setAt(at() + 1);
    else props.opening.onClose();
  };
  const join = async (w: Wanted, name?: string) => {
    await api.request("POST /api/plugins/dream/projects/{id}/sources", {
      params: { id: String(props.project.id) },
      body: { ...w.source!, name },
    });
    toast.success(
      name ? `${w.name} joins ${props.project.name}` : `Added to ${props.project.name}`,
    );
  };
  /** One left out still joins where it was the pick itself, as one the project goes without. */
  const leave = (w: Wanted) => void (w.source && w.picked && join(w).catch(reportError));
  const note = (w: Wanted) =>
    w.kind === "model"
      ? `What you added to ${props.project.name} needs a model that runs ${w.name}, and none here does. The project can use one once Radiance serves it.`
      : `What you added to ${props.project.name} uses ${w.name}, which isn't installed.`;
  return (
    <For each={props.wanted}>
      {(w, i) => (
        <AddFile
          kind={w.kind}
          open={props.opening.open && at() === i()}
          onClose={() => {
            props.wanted.slice(at()).forEach(leave);
            props.opening.onClose();
          }}
          offer={{
            title: w.kind === "model" ? `Find a Model for ${w.name}` : `Install ${w.name}`,
            note: note(w),
            from: w.from,
            next,
            skip: () => {
              leave(w);
              next();
            },
            installed: (d?: AgentDownload) => {
              if (!w.source) return;
              if (d) void join(w, d.name.replace(/\.[^.]+$/, "")).catch(reportError);
              else leave(w);
            },
          }}
        />
      )}
    </For>
  );
}
