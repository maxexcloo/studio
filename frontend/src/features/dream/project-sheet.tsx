import { useNavigate } from "@solidjs/router";
import { Pencil } from "lucide";
import { For, Loading, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { DreamProject } from "../../api/types.gen";
import { leave } from "../../lib/back";
import { count } from "../../lib/format";
import { follow } from "../../lib/link";
import { desktop } from "../../lib/viewport";
import { mediaOf } from "../../queries/dream";
import {
  useAttachChat,
  useProject,
  useProjectChats,
  useProjectResults,
  useProposals,
  useSaveProject,
} from "../../queries/dream-projects";
import { hasPlugin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Chip } from "../../ui/chips";
import { Empty, LoadingState } from "../../ui/empty";
import { Preview } from "../../ui/group";
import { Guard } from "../../ui/guard";
import { Icon } from "../../ui/icon";
import { Sheet } from "../../ui/sheet";
import { Stats, type Stat } from "../../ui/stat-table";
import { SwitchRow } from "../../ui/switch";
import { noop } from "../gallery/item-jobs";
import { TileThumbs } from "../gallery/tile-actions";
import { useOpenViewer } from "../viewer/link";
import { limitBadges } from "./limits";
import { ProjectChanges } from "./project-changes";
import { useAnimateChoices } from "./project-form";
import { useLimitNames } from "./project-limits";

/** A project's figures; a share says nothing of a project that takes every turn or none. */
export const projectStats = (p: DreamProject, discarded?: boolean): Stat[] => [
  ["Kept", String(p.stats.kept || "")],
  ["Liked", String(p.stats.liked || "")],
  ...(discarded ? [["Discarded", String(p.stats.discarded || "")] as const] : []),
  ["Missed Brief", String(p.stats.missed || "")],
  ["Brief Score", p.stats.review === null ? "" : `${p.stats.review.toFixed(1)}/10`],
  ["Turns", p.enabled && p.stats.share < 1 ? `${Math.round(p.stats.share * 100)}%` : ""],
];

/** A project's sheet at /library/projects?project=:id: its switches, brief, limits, results and changes. */
export function ProjectSheet(props: { id?: number; onEdit: (p: DreamProject) => void }) {
  const navigate = useNavigate();
  const close = () => leave(() => navigate("/library/projects", { replace: true }));
  return (
    <Sheet
      open={props.id !== undefined}
      onOpenChange={(o) => !o && close()}
      title="Project"
      placement="right"
      tall={!desktop()}
      routed
    >
      <Show when={props.id}>
        {(id) => (
          <Loading fallback={<LoadingState label="Loading Project" />}>
            <Detail id={id()} onEdit={props.onEdit} />
          </Loading>
        )}
      </Show>
    </Sheet>
  );
}

function Detail(props: { id: number; onEdit: (p: DreamProject) => void }) {
  const project = useProject(() => props.id);
  return (
    <Show
      when={project.isSuccess && !project.data.archived && project.data}
      fallback={<Empty>That project no longer exists.</Empty>}
    >
      {(p) => <Body project={p()} onEdit={props.onEdit} />}
    </Show>
  );
}

function Body(props: { project: DreamProject; onEdit: (p: DreamProject) => void }) {
  const navigate = useNavigate();
  const me = useMe();
  const openViewer = useOpenViewer();
  const save = useSaveProject();
  const names = useLimitNames();
  const animate = useAnimateChoices(() => props.project.animationTheme ?? "");
  const proposals = useProposals();
  const results = useProjectResults(() => props.project.id);
  const attached = useProjectChats(() => hasPlugin(me, "chat"));
  const attach = useAttachChat();
  const chats = () => (attached.data ?? []).filter((c) => c.projectId === props.project.id);
  const p = () => props.project;
  const set = (patch: Partial<DreamProject>) =>
    save.mutate({ id: p().id, input: { ...p(), ...patch, constraints: p().constraints } });
  const brief = () =>
    [
      ["Brief", p().brief.description],
      ["Styles", p().brief.styles],
      ["Avoid", p().brief.avoid],
      ["Preferred LoRAs", (p().brief.loras ?? []).map(names.lora).join(", ")],
      ["Animate Template", p().animationTheme && animate.label()],
    ].filter(([, v]) => v);
  const limits = () => limitBadges(p().constraints, names);
  const waiting = () => (proposals.data ?? []).filter((x) => x.projectId === p().id).length;
  const items = () => results.data.flatMap(mediaOf);
  /** Dream's own score of each result, by media id. */
  const scores = () =>
    new Map(results.data.flatMap((c) => c.choices ?? []).map((c) => [c.mediaId, c.aiScore]));
  return (
    <div class="space-y-5">
      <div class="flex items-center gap-2">
        <h3 class="min-w-0 flex-1 truncate text-lg font-medium">{p().name}</h3>
        <Button variant="secondary" size="sm" onClick={() => props.onEdit(p())}>
          <Icon of={Pencil} />
          Edit
        </Button>
      </div>
      <Stats stats={projectStats(p(), true)} />
      <section class="divide-y divide-separator rounded-lg bg-(--card-surface) px-4">
        <SwitchRow label="Enabled" checked={p().enabled} onChange={(enabled) => set({ enabled })} />
        <SwitchRow
          label="Higher Priority"
          checked={p().favoured}
          onChange={(favoured) => set({ favoured })}
        />
        <Show when={hasPlugin(me, "taste")}>
          <SwitchRow
            label="Contribute to Taste"
            hint="Future ratings shape your account's Taste. The project keeps them either way."
            checked={!p().localTaste}
            onChange={(on) => set({ localTaste: !on })}
          />
        </Show>
      </section>
      <Show when={chats().length}>
        <section class="space-y-1">
          <h3 class="text-xs text-muted">Chats</h3>
          <div role="list" class="divide-y divide-separator rounded-lg bg-(--card-surface) px-4">
            <Preview items={chats()}>
              {(c) => (
                <div role="listitem" class="flex items-center gap-2 py-2">
                  <a
                    href={`/chat/${c.chatId}`}
                    class="min-w-0 flex-1 truncate text-sm outline-none focus-visible:status-focused"
                  >
                    {c.title}
                  </a>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => attach.mutate({ chat: c.chatId })}
                  >
                    Remove
                  </Button>
                </div>
              )}
            </Preview>
          </div>
        </section>
      </Show>
      <section class="space-y-1">
        <h3 class="text-xs text-muted">Creative Brief</h3>
        <For each={brief()} fallback={<Empty compact>No brief yet.</Empty>}>
          {([label, value]) => (
            <p class="text-sm">
              <span class="text-muted">{label}: </span>
              {value}
            </p>
          )}
        </For>
      </section>
      <section class="space-y-1">
        <h3 class="text-xs text-muted">Generation Limits</h3>
        <div class="flex flex-wrap gap-1.5">
          <For each={limits()} fallback={<Empty compact>No limits set.</Empty>}>
            {(l) => <Chip size="sm">{l}</Chip>}
          </For>
        </div>
      </section>
      <Show when={waiting()}>
        <Button variant="secondary" onClick={() => navigate(`/library/suggestions?for=${p().id}`)}>
          {count(waiting(), "Suggestion")} Waiting
        </Button>
      </Show>
      <section class="space-y-2">
        <h3 class="text-xs text-muted">Results</h3>
        <Guard compact what="the results">
          <div class="grid grid-cols-4 gap-1">
            <For
              each={items()}
              keyed={(m) => m.id}
              fallback={
                <Empty compact class="col-span-4">
                  No results yet.
                </Empty>
              }
            >
              {(m) => (
                <div class="relative aspect-square overflow-hidden rounded-sm bg-default">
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
                  <Show when={scores().get(m().id) !== undefined}>
                    <span class="pointer-events-none absolute bottom-(--tile-inset) left-(--tile-inset) rounded-xl bg-scrim px-2 py-0.75 text-xs leading-4 text-on-media tabular-nums">
                      {scores().get(m().id)}/10
                    </span>
                  </Show>
                  <TileThumbs item={m()} onStar={noop} onHide={noop} quiet />
                </div>
              )}
            </For>
          </div>
          <Show when={results.hasNextPage}>
            <div class="flex justify-center">
              <Button
                variant="secondary"
                disabled={results.isFetchingNextPage}
                onClick={() => void results.fetchNextPage()}
              >
                Load More
              </Button>
            </div>
          </Show>
        </Guard>
      </section>
      <ProjectChanges project={p()} />
    </div>
  );
}
