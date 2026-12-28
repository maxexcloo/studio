import { useNavigate } from "@solidjs/router";
import { Pencil, Undo2 } from "lucide";
import { For, Loading, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { DreamProject, DreamProjectInputInput } from "../../api/types.gen";
import { leave } from "../../lib/back";
import { follow } from "../../lib/link";
import { desktop } from "../../lib/viewport";
import { noop, ready } from "../../queries/client";
import { mediaOf } from "../../queries/dream";
import {
  useAttachChat,
  useProject,
  useProjectChats,
  useProjectResults,
  useProjectSources,
  useProposals,
  useRemoveSource,
  useRestoreProject,
  useSaveProject,
} from "../../queries/dream-projects";
import { hasPlugin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Chip } from "../../ui/chips";
import { Empty, LoadingState } from "../../ui/empty";
import { Group, Preview, RecordRow } from "../../ui/group";
import { Guard } from "../../ui/guard";
import { Icon } from "../../ui/icon";
import { More } from "../../ui/load-more";
import { Section } from "../../ui/section";
import { Sheet } from "../../ui/sheet";
import { Stats, type Stat } from "../../ui/stat-table";
import { SwitchRow } from "../../ui/switch";
import { PILL, TileFoot, TileHead } from "../../ui/tile-corners";
import { showResults } from "../gallery/show-results";
import { TileThumbs } from "../gallery/tile-actions";
import { useOpenViewer } from "../viewer/link";
import { castNames, limitBadges, NO_MODEL } from "./limits";
import { ProjectChanges } from "./project-changes";
import { useAnimateChoices } from "./project-form";
import { useLimitNames } from "./project-limits";
import { bringsProject } from "./proposal-diff";
import { SuggestedChange, type SuggestionActions } from "./suggestions";

/** A project's figures; a share says nothing of a project that takes every turn or none. */
export const projectStats = (p: DreamProject, discarded?: boolean): Stat[] => [
  ["Kept", String(p.stats.kept || "")],
  ["Liked", String(p.stats.liked || "")],
  ...(discarded ? [["Discarded", String(p.stats.discarded || "")] as const] : []),
  ["Missed Brief", String(p.stats.missed || "")],
  ["Brief Score", p.stats.review === null ? "" : `${p.stats.review.toFixed(1)}/10`],
  ["Turns", p.enabled && p.stats.share < 1 ? `${Math.round(p.stats.share * 100)}%` : ""],
];

/** What the page does with the changes suggested to the project. */
type Suggested = {
  onDecided: SuggestionActions["onDecided"];
  onEditSuggestion: SuggestionActions["onEdit"];
};

/** A project's sheet at /dream-settings/projects?project=:id: the changes suggested to it, its switches, brief, limits, results and changes. */
export function ProjectSheet(
  props: {
    id?: number;
    /** The listed project the sheet is of, which names it and takes Edit, or Restore once deleted. */
    project?: DreamProject;
    onEdit: (p: DreamProject) => void;
  } & Suggested,
) {
  const navigate = useNavigate();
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
            <Detail
              id={id()}
              onDecided={props.onDecided}
              onEditSuggestion={props.onEditSuggestion}
            />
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

function Detail(props: { id: number } & Suggested) {
  const project = useProject(() => props.id);
  return (
    <Show when={project.isSuccess && project.data} fallback={<Empty>Project Not Found</Empty>}>
      {(p) => (
        <Body project={p()} onDecided={props.onDecided} onEditSuggestion={props.onEditSuggestion} />
      )}
    </Show>
  );
}

function Body(props: { project: DreamProject } & Suggested) {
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
  // Only what a project's input holds goes back; the server refuses any other field.
  const set = (patch: Partial<DreamProjectInputInput>) => {
    const {
      name,
      brief,
      constraints,
      animationTheme,
      cast,
      enabled,
      favoured,
      localTaste,
      tryOff,
      version,
    } = p();
    save.mutate({
      id: p().id,
      input: {
        name,
        brief,
        constraints,
        animationTheme,
        cast,
        enabled,
        favoured,
        localTaste,
        tryOff,
        version,
        ...patch,
      },
    });
  };
  const brief = () =>
    [
      ["Description", p().brief.description],
      ["Styles", p().brief.styles],
      ["Avoid", p().brief.avoid],
      ["Preferred LoRAs", (p().brief.loras ?? []).map(names.lora).join(", ")],
      ["Animate Template", p().animationTheme && animate.label()],
    ].filter(([, v]) => v);
  const cast = () => castNames(p().cast, names);
  const limits = () => limitBadges(p().constraints, names);
  const suggested = () =>
    (ready(proposals) ?? []).filter((x) => x.projectId === p().id && !bringsProject(x));
  const items = () => results.data.flatMap(mediaOf);
  /** Dream's own score of each result, by media id. */
  const scores = () =>
    new Map(results.data.flatMap((c) => c.choices ?? []).map((c) => [c.mediaId, c.aiScore]));
  return (
    <div class="space-y-5">
      <Show when={suggested().length}>
        <Section title="Suggestions">
          <For each={suggested()} keyed={(x) => x.id}>
            {(x) => (
              <SuggestedChange
                proposal={x()}
                project={p()}
                onDecided={props.onDecided}
                onEdit={props.onEditSuggestion}
              />
            )}
          </For>
        </Section>
      </Show>
      <Stats stats={projectStats(p(), true)} />
      <Show when={!p().archived}>
        <Group title="Settings">
          <SwitchRow
            label="Enabled"
            checked={p().enabled}
            onChange={(enabled) => set({ enabled })}
          />
          <SwitchRow
            label="Add & Try by Itself"
            hint="Installs what's added and tries it first."
            checked={!p().tryOff}
            onChange={(on) => set({ tryOff: !on })}
          />
          <Show when={hasPlugin(me, "taste")}>
            <SwitchRow
              label="Contribute to Taste"
              hint="Future ratings shape your account's Taste too."
              checked={!p().localTaste}
              onChange={(on) => set({ localTaste: !on })}
            />
          </Show>
          <SwitchRow
            label="Higher Priority"
            hint="Doubles its share of project turns."
            checked={p().favoured}
            onChange={(favoured) => set({ favoured })}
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
        <div class="space-y-1 py-3">
          <For each={brief()}>
            {([label, value]) => (
              <p class="text-sm wrap-break-word">
                <span class="text-muted">{label}: </span>
                {value}
              </p>
            )}
          </For>
        </div>
      </Group>
      <Show when={cast().length}>
        <Group title="Cast">
          <div class="flex flex-wrap gap-1.5 py-3">
            <For each={cast()}>{(name) => <Chip size="sm">{name}</Chip>}</For>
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
              cover={s.media?.[0]}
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
