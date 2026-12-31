import { useNavigate } from "@solidjs/router";
import { Pencil, Undo2 } from "lucide";
import { For, Loading, Show } from "solid-js";

import { coverUrl, thumbUrl } from "../../../api/media";
import type { DreamProject } from "../../../api/types.gen";
import { openCharacter } from "../../../app/openers/characters";
import { SuggestionsButton } from "../../../app/openers/suggestions-button";
import { Guard } from "../../../app/pages/guard";
import { useOpenViewer } from "../../../app/viewer/viewer-link";
import { leave } from "../../../lib/history/back";
import { follow } from "../../../lib/history/link";
import { desktop } from "../../../lib/screen/viewport";
import { hasPlugin, useMe } from "../../../queries/account/settings";
import { noop, ready } from "../../../queries/client/client";
import { useCharacters } from "../../../queries/media/characters";
import { useAttachChat, useProjectChats } from "../../../queries/plugins/projects";
import { useProposals } from "../../../queries/plugins/suggestions";
import { Button } from "../../../ui/buttons/button";
import { Chip } from "../../../ui/buttons/chips";
import { SwitchRow } from "../../../ui/fields/switch";
import { Sheet } from "../../../ui/layers/sheet";
import { Empty, LoadingState } from "../../../ui/marks/empty";
import { Icon } from "../../../ui/marks/icon";
import { PILL, TileFoot, TileHead } from "../../../ui/media/tile-corners";
import { More } from "../../../ui/pages/load-more";
import { Group, Preview, RecordRow } from "../../../ui/rows/group";
import { Stats, type Stat } from "../../../ui/rows/stat-table";
import { TileThumbs } from "../../gallery/tile/tile-actions";
import { showResults } from "../../items/send/show-results";
import { mediaOf } from "../queries/deck";
import {
  useEditProject,
  useProject,
  useProjectResults,
  useProjectSources,
  useRemoveSource,
  useRestoreProject,
} from "../queries/projects";
import { limitBadges, NO_MODEL } from "./limits";
import { ProjectChanges } from "./project-changes";
import { useAnimateChoices } from "./project-form";
import { useLimitNames } from "./project-limits";
import { bringsProject } from "./proposal-diff";

/** A project's figures; a share says nothing of a project that takes every turn or none. */
export const projectStats = (p: DreamProject, discarded?: boolean): Stat[] => [
  ["Kept", String(p.stats.kept || "")],
  ["Liked", String(p.stats.liked || "")],
  ...(discarded ? [["Discarded", String(p.stats.discarded || "")] as const] : []),
  ["Missed Brief", String(p.stats.missed || "")],
  ["Brief Score", p.stats.review === null ? "" : `${p.stats.review.toFixed(1)}/10`],
  ["Turns", p.enabled && p.stats.share < 1 ? `${Math.round(p.stats.share * 100)}%` : ""],
];

/** A project's sheet at /dream-settings/projects?project=:id: its switches, brief, limits, results and changes. */
export function ProjectSheet(props: {
  id?: number;
  /** The listed project the sheet is of, which names it and takes Edit, or Restore once deleted. */
  project?: DreamProject;
  onEdit: (p: DreamProject) => void;
}) {
  const navigate = useNavigate();
  const proposals = useProposals();
  const suggested = () =>
    (ready(proposals) ?? []).filter((x) => x.projectId === props.id && !bringsProject(x)).length;
  const close = () => leave(() => navigate("/dream-settings/projects", { replace: true }));
  return (
    <Sheet
      open={props.id !== undefined}
      onOpenChange={(o) => !o && close()}
      title={props.project?.name ?? "Project"}
      actions={
        <Show when={props.project}>
          {(p) => (
            <Show when={!p().archived} fallback={<RestoreButton id={p().id} />}>
              <Show when={suggested()}>{(n) => <SuggestionsButton count={n()} />}</Show>
              <Button variant="secondary" size="sm" onClick={() => props.onEdit(p())}>
                <Icon of={Pencil} />
                Edit
              </Button>
            </Show>
          )}
        </Show>
      }
      placement="right"
      tall={!desktop()}
      routed
    >
      <Show when={props.id}>
        {(id) => (
          <Loading fallback={<LoadingState label="Loading Project" />}>
            <Detail id={id()} />
          </Loading>
        )}
      </Show>
    </Sheet>
  );
}

/** Brings a deleted project back as it was. */
export function RestoreButton(props: { id: number }) {
  const restore = useRestoreProject();
  return (
    <Button
      variant="secondary"
      size="sm"
      disabled={restore.isPending}
      onClick={() => restore.mutate(props.id)}
    >
      <Icon of={Undo2} />
      Restore
    </Button>
  );
}

function Detail(props: { id: number }) {
  const project = useProject(() => props.id);
  return (
    <Show when={project.isSuccess && project.data} fallback={<Empty>Project Not Found</Empty>}>
      {(p) => <Body project={p()} />}
    </Show>
  );
}

function Body(props: { project: DreamProject }) {
  const navigate = useNavigate();
  const me = useMe();
  const openViewer = useOpenViewer();
  const edit = useEditProject();
  const names = useLimitNames();
  const characters = useCharacters();
  const animate = useAnimateChoices(() => props.project.animationTheme ?? "");
  const results = useProjectResults(() => props.project.id);
  const attached = useProjectChats(() => hasPlugin(me, "chat"));
  const attach = useAttachChat();
  const chats = () => (attached.data ?? []).filter((c) => c.projectId === props.project.id);
  const p = () => props.project;
  const brief = (): Stat[] =>
    [
      ["Description", p().brief.description],
      ["Styles", p().brief.styles],
      ["Avoid", p().brief.avoid],
      ["Preferred LoRAs", (p().brief.loras ?? []).map(names.lora).join(", ")],
      ["Animate Template", (p().animationTheme && animate.label()) || undefined],
    ].filter((s): s is [string, string] => !!s[1]);
  const cast = () =>
    (p().cast?.characters ?? []).flatMap((id) => {
      const c = ready(characters)?.find((x) => x.id === id);
      return c ? [c] : [];
    });
  const limits = () => limitBadges(p().constraints, names);
  const items = () => results.data.flatMap(mediaOf);
  /** Dream's own score of each result, by media id. */
  const scores = () =>
    new Map(results.data.flatMap((c) => c.choices ?? []).map((c) => [c.mediaId, c.aiScore]));
  return (
    <div class="space-y-5">
      <Stats stats={projectStats(p(), true)} />
      <Show when={!p().archived}>
        <Group title="Settings">
          <SwitchRow
            label="Enabled"
            checked={p().enabled}
            onChange={(enabled) => edit(p(), { enabled })}
          />
          <SwitchRow
            label="Add & Try by Itself"
            hint="Offers to install what additions need, and tries new LoRAs first."
            checked={!p().tryOff}
            onChange={(on) => edit(p(), { tryOff: !on })}
          />
          <Show when={hasPlugin(me, "taste")}>
            <SwitchRow
              label="Contribute to Taste"
              hint="Future ratings shape your account's Taste too."
              checked={!p().localTaste}
              onChange={(on) => edit(p(), { localTaste: !on })}
            />
          </Show>
          <SwitchRow
            label="Higher Priority"
            hint="Doubles its share of project turns."
            checked={p().favoured}
            onChange={(favoured) => edit(p(), { favoured })}
          />
        </Group>
      </Show>
      <Show when={chats().length}>
        <Group title="Chats">
          <Preview items={chats()}>
            {(c) => (
              <RecordRow
                name={c.title}
                oneLine
                href={`/chat/${c.chatId}`}
                onOpen={() => navigate(`/chat/${c.chatId}`)}
                trailing={
                  <Button
                    variant="secondary"
                    size="sm"
                    title="Detaches this chat from the project."
                    onClick={() => attach.mutate({ chat: c.chatId })}
                  >
                    Remove
                  </Button>
                }
              />
            )}
          </Preview>
        </Group>
      </Show>
      <Group title="Creative Brief" empty={!brief().length && "No Brief"}>
        <div class="py-3">
          <Stats layout="words" stats={brief()} />
        </div>
      </Group>
      <Show when={cast().length}>
        <Group title="Cast">
          <div class="flex flex-wrap gap-1.5 py-3 pointer-coarse:gap-y-3">
            <For each={cast()} keyed={(c) => c.id}>
              {(c) => (
                <Chip size="sm" onClick={() => openCharacter({ character: c() })}>
                  <span class="truncate">{c().name}</span>
                </Chip>
              )}
            </For>
          </div>
        </Group>
      </Show>
      <Show when={limits().length}>
        <Group title="Generation Limits">
          <div class="flex flex-wrap gap-1.5 py-3">
            <Show when={p().noModel}>
              <Chip size="sm" tone="warning">
                {NO_MODEL}
              </Chip>
            </Show>
            <For each={limits()}>{(l) => <Chip size="sm">{l}</Chip>}</For>
          </div>
        </Group>
      </Show>
      <Sources project={p().id} />
      <ProjectChanges project={p()} />
      <Group
        title="Results"
        action={
          <Show when={results.isSuccess && items().length}>
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                void showResults(navigate, {
                  origin: "dream",
                  ref: String(p().id),
                  title: p().name,
                })
              }
            >
              Show in Gallery
            </Button>
          </Show>
        }
      >
        <Guard compact what="the results">
          <div class="grid grid-cols-4 gap-1 py-3">
            <For
              each={items()}
              keyed={(m) => m.id}
              fallback={
                <Empty compact class="col-span-4">
                  No Results
                </Empty>
              }
            >
              {(m) => (
                <div class="relative aspect-square overflow-hidden rounded-tile bg-default">
                  <a
                    href={openViewer.href(
                      m(),
                      items().map((i) => i.id),
                    )}
                    onClick={(e) =>
                      follow(e, () =>
                        openViewer(
                          m(),
                          items().map((i) => i.id),
                        ),
                      )
                    }
                    draggable="false"
                    aria-label="Open Result"
                    class="block size-full outline-none focus-visible:status-focused"
                  >
                    <img src={thumbUrl(m())} alt="" loading="lazy" class="size-full object-cover" />
                  </a>
                  <TileHead
                    shown="always"
                    actions="never"
                    badges={
                      <Show when={scores().get(m().id) !== undefined}>
                        <span class={PILL}>{scores().get(m().id)}/10</span>
                      </Show>
                    }
                  />
                  <TileFoot
                    caption="never"
                    buttons={<TileThumbs item={m()} onStar={noop} onHide={noop} quiet />}
                  />
                </div>
              )}
            </For>
          </div>
          <More query={results} />
        </Guard>
      </Group>
    </div>
  );
}

const SITES: Record<string, string> = { civitai: "Civitai", gallery: "Gallery", reddit: "Reddit" };

/** What was added to the project from Civitai, Reddit or the gallery; Remove keeps what it brought. */
function Sources(props: { project: number }) {
  const openViewer = useOpenViewer();
  const sources = useProjectSources(() => props.project);
  const remove = useRemoveSource();
  return (
    <Show when={sources.data?.length}>
      <Group title="Sources">
        <Preview items={sources.data ?? []}>
          {(s) => (
            <RecordRow
              name={s.title || SITES[s.site]!}
              flags={[SITES[s.site]]}
              meta={s.note}
              cover={coverUrl(s.media?.[0])}
              lead={
                <Show when={!s.media?.length && s.picture}>
                  {(src) => (
                    <img
                      src={src()}
                      alt=""
                      loading="lazy"
                      class="size-10 shrink-0 rounded-sm object-cover"
                    />
                  )}
                </Show>
              }
              onOpen={
                s.media?.length
                  ? () =>
                      openViewer(
                        { id: s.media![0]!, kind: s.kind === "video" ? "video" : "image" },
                        s.media!,
                      )
                  : s.link
                    ? () => void window.open(s.link, "_blank", "noopener,noreferrer")
                    : undefined
              }
              trailing={
                <Button
                  variant="secondary"
                  size="sm"
                  title="Removes this source; imported items stay."
                  onClick={() => remove.mutate({ project: props.project, source: s.id })}
                >
                  Remove
                </Button>
              }
            />
          )}
        </Preview>
      </Group>
    </Show>
  );
}
