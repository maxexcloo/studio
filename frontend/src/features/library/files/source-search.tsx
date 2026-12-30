import type { JSX } from "@solidjs/web";
import { useQuery } from "@tanstack/solid-query";
import { type IconNode, Box, Layers } from "lucide";
import { createSignal, For, Show } from "solid-js";

import { api } from "../../../api/client";
import type { LibraryFileListing, LibraryHubRepo } from "../../../api/types.gen";
import { libraryQueries } from "../../../data/library/library";
import { bytes, compact } from "../../../lib/values/format";
import { hasPlugin, useMe } from "../../../queries/account/settings";
import { ready } from "../../../queries/client/client";
import { gated } from "../../../queries/client/gate";
import { useFiles } from "../../../queries/library/library";
import { Empty } from "../../../ui/marks/empty";
import { ErrorMessage } from "../../../ui/marks/error-message";
import { Icon } from "../../../ui/marks/icon";
import { Group, RecordRow } from "../../../ui/rows/group";
import { Stats } from "../../../ui/rows/stat-table";
import { civitaiKeys } from "../../civitai/queries";

/** A result's picture, or its kind's icon where it has none or it fails to load. */
const Picture = (props: { src?: string; icon: IconNode }) => (
  <span class="relative grid size-10 shrink-0 place-items-center overflow-hidden rounded-md bg-default text-muted">
    <Icon of={props.icon} />
    <Show when={props.src}>
      {(src) => (
        <img
          src={src()}
          alt=""
          loading="lazy"
          decoding="async"
          onError={(e) => (e.currentTarget.hidden = true)}
          class="absolute inset-0 size-full object-cover"
        />
      )}
    </Show>
  </span>
);

const line = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join(" · ");

/** The disk a folder's files are on; for models, the one holding the given models folder. */
export const diskOf = (
  files: LibraryFileListing | null | undefined,
  folder: string | undefined,
  modelDir?: string,
) =>
  files?.disks?.find((d) =>
    modelDir ? d.modelDirs?.includes(modelDir) : !!folder && d.directories?.includes(folder),
  );

/**
 * New's search of Civitai (LoRAs, with the Civitai plugin on) and Hugging Face: each result with
 * its picture, family, licence and downloads, and whether it is installed. Picking a Civitai
 * result, or a Hugging Face repository's file, hands its link back for New to show and install.
 */
export function SourceSearch(props: {
  q: string;
  kind: "lora" | "model" | undefined;
  /** The models folder a model goes into, where there are several. */
  modelDir?: string;
  onPick: (link: string) => void;
}) {
  const me = useMe();
  const files = useFiles();
  const folder = () => (props.kind ? `${props.kind}s` : undefined);
  // The first page of Civitai's LoRAs; a reader never waits on it while it isn't asked.
  const civitai = useQuery(() => {
    const query = { q: props.q, kind: ["lora", "locon"], limit: "6" };
    return gated(
      {
        queryKey: [...civitaiKeys.models(query), "first"],
        queryFn: () => api.request("GET /api/plugins/civitai/models", { query }),
      },
      props.kind === "lora" && hasPlugin(me, "civitai"),
      { items: [] },
    );
  });
  const hub = useQuery(() => libraryQueries.hub(props.q, props.kind ?? ""));
  const models = () => ready(civitai)?.items ?? [];
  const repos = () => ready(hub)?.repos ?? [];
  const searching = () => hub.isPending || civitai.isPending;
  const icon = () => (props.kind === "model" ? Box : Layers);
  return (
    <div class="space-y-3">
      <Show when={models().length}>
        <Group title="Civitai">
          <For each={models()} keyed={(m) => m.id}>
            {(m) => {
              const version = () => m().modelVersions?.[0];
              return (
                <RecordRow
                  name={m().name}
                  lead={
                    <Picture
                      icon={Layers}
                      src={version()?.images?.find((i) => i.type !== "video")?.thumbnail}
                    />
                  }
                  flags={[m().modelVersions?.some((v) => v.imported) && "Installed"]}
                  facts={
                    <Stats
                      layout="row"
                      stats={[
                        ["Base Model", version()?.baseModel],
                        ["Licence", m().licence],
                        ["Downloads", m().stats ? compact(m().stats!.downloadCount) : undefined],
                      ]}
                    />
                  }
                  onOpen={() => props.onPick(`https://civitai.com/models/${m().id}`)}
                />
              );
            }}
          </For>
        </Group>
      </Show>
      <Show when={hub.error}>{(e) => <ErrorMessage>{(e() as Error).message}</ErrorMessage>}</Show>
      <Show when={repos().length}>
        <Group title="Hugging Face">
          <For each={repos()} keyed={(r) => r.repo}>
            {(r) => (
              <HubRepo
                repo={r()}
                icon={icon()}
                folder={folder()}
                modelDir={props.modelDir}
                files={ready(files)}
                onPick={props.onPick}
              />
            )}
          </For>
        </Group>
      </Show>
      <Show when={!searching() && !models().length && !repos().length && !hub.error}>
        <Empty compact>Nothing Found</Empty>
      </Show>
    </div>
  );
}

/** A Hugging Face repository, which opens on the files in it Radiance loads. */
function HubRepo(props: {
  repo: LibraryHubRepo;
  icon: IconNode;
  folder: string | undefined;
  modelDir?: string;
  files: LibraryFileListing | null | undefined;
  onPick: (link: string) => void;
}) {
  const [open, setOpen] = createSignal(false);
  const listing = useQuery(() => ({
    ...libraryQueries.hubFiles(props.repo.repo, props.folder === "models" ? "model" : ""),
    enabled: open(),
  }));
  const installed = (name: string) =>
    !!props.files?.files?.some((f) => f.name === name.split("/").pop());
  // Free space on the disk holding the kind's folder, where Studio can tell.
  const free = () => diskOf(props.files, props.folder, props.modelDir)?.free;
  const fits = (size: number) => free() === undefined || size <= free()!;
  return (
    <>
      <RecordRow
        name={props.repo.repo}
        lead={<Picture icon={props.icon} src={props.repo.picture} />}
        flags={[props.repo.gated && "Gated"]}
        facts={
          <Stats
            layout="row"
            stats={[
              ["Base Model", props.repo.bases?.[0]],
              ["Licence", props.repo.licence],
              ["Downloads", compact(props.repo.downloads)],
            ]}
          />
        }
        expanded={open()}
        onOpen={() => setOpen(!open())}
      />
      <Show when={open()}>
        <Show
          when={ready(listing)}
          fallback={
            <Note>
              {listing.error ? "Hugging Face didn't list its files" : "Listing its files…"}
            </Note>
          }
        >
          {(l) => (
            <Show when={l().files?.length} fallback={<Note>No weights in this repository</Note>}>
              <For each={l().files ?? []} keyed={(f) => f.name}>
                {(f) => (
                  <RecordRow
                    name={f().name}
                    oneLine
                    flags={[installed(f().name) && "Installed"]}
                    wrapMeta
                    meta={line(
                      bytes(f().size),
                      f().refused ??
                        (!fits(f().size)
                          ? "Too big for the disk"
                          : (f().cards ?? 0) > 1 && `Takes ${f().cards} cards`),
                    )}
                    onOpen={
                      !f().refused && fits(f().size) ? () => props.onPick(f().link) : undefined
                    }
                  />
                )}
              </For>
            </Show>
          )}
        </Show>
      </Show>
    </>
  );
}

const Note = (props: { children: JSX.Element }) => (
  <p class="py-3 text-center text-sm text-muted">{props.children}</p>
);
