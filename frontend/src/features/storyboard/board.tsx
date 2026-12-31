import { Image, MessageSquare, Pencil, Plus, Sparkles } from "lucide";
import { createSignal, For, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { StoryboardShot, StoryboardStoryboard } from "../../api/types.gen";
import { openCharacter } from "../../app/openers/characters";
import { useAskChat } from "../../app/openers/handover";
import { useOpenViewer } from "../../app/viewer/viewer-link";
import { useAppNavigate } from "../../lib/history/navigate";
import { desktop } from "../../lib/screen/viewport";
import { duration } from "../../lib/values/format";
import { hasPlugin, patchCached, useMe } from "../../queries/account/settings";
import { noop, ready } from "../../queries/client/client";
import { usePreviews, useQueueJobs } from "../../queries/jobs/jobs";
import { useCharacters } from "../../queries/media/characters";
import { Toolbar } from "../../ui/bars/toolbar";
import { Button } from "../../ui/buttons/button";
import { Chip } from "../../ui/buttons/chips";
import { EachOpening } from "../../ui/layers/opening";
import { Empty, LoadingState } from "../../ui/marks/empty";
import { ErrorMessage } from "../../ui/marks/error-message";
import { Icon } from "../../ui/marks/icon";
import { GeneratingPreview } from "../../ui/media/generating-preview";
import { Poster } from "../../ui/media/tile-media";
import { Menu, type MenuItem, MoreButton } from "../../ui/menus/menu";
import { menuSection } from "../../ui/menus/menu-items";
import { Page } from "../../ui/pages/page";
import { RecordRow } from "../../ui/rows/group";
import {
  createReorder,
  type Drag,
  Grip,
  type MoveActions,
  MoveButtons,
} from "../../ui/rows/reorder";
import { LongText } from "../../ui/text/long-text";
import { ratio } from "../models/profile";
import { storyboardKeys } from "./cache";
import { type StoryboardDraft, StoryboardForm } from "./form";
import { Header, lengthOf } from "./header";
import { nameOf, useDeleteItem, useShotItems } from "./menu";
import { Next } from "./next";
import { useOrderShots, useWriteShots } from "./queries";
import { ShotForm } from "./shot-form";
import { approvedOf, filmed, filming, making, nextStep, unseen } from "./stills";
import { WriteShots } from "./write";

const names = (people: { name: string }[] | null) => (people ?? []).map((c) => c.name).join(", ");

/** The work that failed on a shot's still, or on its clip once it has gone on to one. */
const failure = (s: StoryboardShot) => {
  const job = filmed(s) ? s.clipJob : s.job;
  return job?.status === "failed" ? job : undefined;
};
/** The clip a shot shows: none while its still is being chosen again. */
const shownClip = (s: StoryboardShot) => (s.approved ? s.clip : undefined);
/** Where a shot's still stands, then its clip once it has gone on to one, for its row. */
const standing = (s: StoryboardShot) => {
  if (making(s) || filming(s)) return "Making";
  if (failure(s)) return "Failed";
  if (filmed(s)) return s.clipStale ? "Clip Out of Date" : s.clip && "Clip Ready";
  return s.approved ? "Approved" : s.stale && "Out of Date";
};

/**
 * One storyboard: its brief and its shots in playing order, to write, edit and rearrange, then a
 * still of each to make and approve and the video made from them. One filled button is what it needs
 * next.
 */
export function Board(props: { storyboard: StoryboardStoryboard; back: () => void }) {
  const me = useMe();
  const characters = useCharacters();
  const navigate = useAppNavigate(),
    openViewer = useOpenViewer();
  const askChat = useAskChat();
  const deleteItem = useDeleteItem();
  const write = useWriteShots();
  const move = useOrderShots();
  const b = () => props.storyboard;
  const shots = () => b().shots ?? [];
  const [draft, setDraft] = createSignal<StoryboardDraft>();
  const [editing, setEditing] = createSignal<{ shot?: StoryboardShot }>();
  const [asking, setAsking] = createSignal(false);
  // Its write goes on through a reload, so Studio says whether one is under way.
  const writing = () => write.isPending || b().writing;
  const writes = () => !!me.data?.access.features?.promptAssistant;

  const step = () => nextStep(b());
  const pictured = () => shots().some((s) => s.still || s.job);
  const summary = () => {
    return [lengthOf(shots().length, b().length), pictured() && approvedOf(shots())]
      .filter(Boolean)
      .join(" · ");
  };

  const ids = () => shots().map((s) => String(s.id));
  const arrange = (order: string[]) => {
    const { id } = b();
    // The new order shows at once; one refused reads the shots again.
    const { rollBack } = patchCached<StoryboardStoryboard>(
      storyboardKeys.storyboard(id),
      (was) => ({
        ...was,
        shots: order.flatMap((o) => was.shots?.find((s) => String(s.id) === o) ?? []),
      }),
    );
    void move.mutate({ id, shots: order.map(Number) }).catch(rollBack);
    reorder.reset();
  };
  const reorder = createReorder(ids, () => true, arrange);
  const rows = () =>
    (reorder.order() ?? ids()).flatMap((id) => shots().find((s) => String(s.id) === id) ?? []);
  const swap = (at: number, to: number) => {
    const order = ids();
    order.splice(to, 0, ...order.splice(at, 1));
    arrange(order);
  };

  const review = () => navigate(`/storyboard/${b().id}/review`);
  /** Opens a shot's clip once it has one, else its still, among the other shots'. */
  const look = (s: StoryboardShot) => {
    const clip = shownClip(s);
    openViewer(
      clip ? { id: clip.id, kind: "video" } : { id: s.still!.id, kind: "image" },
      shots().flatMap((each) => (clip ? shownClip(each) : each.still)?.id ?? []),
    );
  };
  const items = (): MenuItem[] => [
    ...menuSection([
      {
        label: "Edit",
        icon: <Icon of={Pencil} />,
        onSelect: () => {
          const { id, title, brief, characters, aspect, imageModel, videoModel } = b();
          setDraft({
            id,
            title,
            brief,
            characters: (characters ?? []).map((c) => c.id),
            aspect,
            imageModel,
            videoModel,
            stills: pictured(),
          });
        },
      },
      ...(writes() && shots().length
        ? [
            {
              label: "Write Again…",
              icon: <Icon of={Sparkles} />,
              disabled: writing() || !b().brief,
              onSelect: () => setAsking(true),
            },
          ]
        : []),
      ...(hasPlugin(me, "chat")
        ? [
            {
              label: "Chat About This",
              icon: <Icon of={MessageSquare} />,
              onSelect: () => {
                const { id, title, brief } = b();
                askChat({
                  text: "",
                  placeholder: "What should change in this storyboard?",
                  images: [],
                  files: [
                    {
                      name: nameOf(b()),
                      text: JSON.stringify({ storyboard: id, title, brief, shots: shots() }),
                    },
                  ],
                });
              },
            },
          ]
        : []),
    ]),
    deleteItem(b(), props.back),
  ];
  return (
    <>
      <Header title={nameOf(b())} summary={summary()} back={props.back}>
        <Menu label="Storyboard" lone items={items()} trigger={(p) => <MoreButton {...p} />} />
      </Header>
      <div class="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
        <Page width="reading" class="flex flex-1 flex-col gap-3 pb-8">
          <Show when={b().brief}>
            {/* Held by a box of its own, as it grows to fill a column. */}
            <div>
              <LongText of={b().id} class="whitespace-pre-wrap">
                {b().brief}
              </LongText>
            </div>
          </Show>
          <Show when={b().characters?.length}>
            <div class="flex flex-wrap gap-1.5 pointer-coarse:gap-y-3">
              <For each={b().characters ?? []} keyed={(c) => c.id}>
                {(c) => {
                  const saved = () => ready(characters)?.find((x) => x.id === c().id);
                  return (
                    <Chip
                      size="sm"
                      onClick={saved() ? () => openCharacter({ character: saved()! }) : undefined}
                    >
                      <span class="truncate">{c().name}</span>
                    </Chip>
                  );
                }}
              </For>
            </div>
          </Show>
          <Toolbar
            placed
            noun="Shots"
            imports={
              <>
                <Button variant="secondary" disabled={writing()} onClick={() => setEditing({})}>
                  <Icon of={Plus} />
                  New Shot
                </Button>
                <Show when={!writing() && step() === "stills" && shots().some(unseen)}>
                  <Button variant="secondary" title="Approve or redo each still" onClick={review}>
                    Review
                  </Button>
                </Show>
              </>
            }
            primary={
              <Show
                when={!shots().length && writes()}
                fallback={
                  <Show when={!writing()}>
                    <Next storyboard={b()} onReview={review} />
                  </Show>
                }
              >
                <Button
                  disabled={!b().brief}
                  title={b().brief ? undefined : "Give it a brief first, with Edit."}
                  pending={writing()}
                  onClick={() => setAsking(true)}
                >
                  <Show when={!writing()}>
                    <Icon of={Sparkles} />
                  </Show>
                  Write
                </Button>
              </Show>
            }
          />
          <Show when={b().videoError}>{(e) => <ErrorMessage>{e()}</ErrorMessage>}</Show>
          <Show when={!writing()} fallback={<LoadingState label="Writing Shots" />}>
            <Show when={rows().length} fallback={<Empty>No Shots</Empty>}>
              <div
                role="list"
                aria-label="Shots"
                data-reorder
                class="divide-y divide-separator rounded-lg bg-(--card-surface) px-4"
              >
                <For each={rows()} keyed={(s) => s.id}>
                  {(s, i) => (
                    <Row
                      storyboard={b()}
                      shot={s()}
                      number={i() + 1}
                      pictured={pictured()}
                      drag={reorder.drag(String(s().id))}
                      move={{
                        canUp: i() > 0,
                        canDown: i() < rows().length - 1,
                        onUp: () => swap(i(), i() - 1),
                        onDown: () => swap(i(), i() + 1),
                      }}
                      onEdit={() => setEditing({ shot: s() })}
                      onLook={() => look(s())}
                    />
                  )}
                </For>
              </div>
            </Show>
          </Show>
        </Page>
      </div>
      <EachOpening of={draft()} onClose={() => setDraft(undefined)}>
        {(from, opening) => <StoryboardForm {...opening} from={from} />}
      </EachOpening>
      <EachOpening of={editing()} onClose={() => setEditing(undefined)}>
        {({ shot }, opening) => <ShotForm {...opening} storyboard={b()} shot={shot} />}
      </EachOpening>
      <WriteShots
        open={asking()}
        onOpenChange={setAsking}
        has={shots().length}
        onWrite={(count) =>
          void write.mutate({ id: b().id, count, replace: !!shots().length }).catch(noop)
        }
      />
    </>
  );
}

/** A shot: its still, which opens it or its clip in the viewer, then its words, which open its form. */
function Row(props: {
  storyboard: StoryboardStoryboard;
  shot: StoryboardShot;
  number: number;
  /** The storyboard has stills, so every row keeps a place for one. */
  pictured: boolean;
  drag: Drag;
  move: MoveActions;
  onEdit: () => void;
  onLook: () => void;
}) {
  const shotItems = useShotItems();
  const s = () => props.shot;
  const line = () =>
    failure(s())?.error ||
    [duration(s().length), s().camera, names(s().characters)].filter(Boolean).join(" · ");
  const still = "relative my-2 w-16 shrink-0 overflow-hidden rounded-sm bg-shade md:w-24";
  const shape = () => ({ "aspect-ratio": Math.max(1, ratio(props.storyboard.aspect)) });
  return (
    <div role="listitem" data-order={props.number - 1} class="flex items-center gap-3">
      <span class="w-4 shrink-0 text-sm text-muted tabular-nums">{props.number}</span>
      <Show when={props.pictured}>
        <Show
          when={s().still}
          fallback={
            <div class={still} style={shape()}>
              <Still shot={s()} />
            </div>
          }
        >
          <button
            type="button"
            aria-label={`Open ${shownClip(s()) ? "Clip" : "Still"} ${props.number}`}
            title={shownClip(s()) ? "Open Clip" : "Open Still"}
            onClick={() => props.onLook()}
            class={[still, "cursor-pointer outline-none focus-visible:status-focused"]}
            style={shape()}
          >
            <Still shot={s()} />
          </button>
        </Show>
      </Show>
      <div class="min-w-0 flex-1">
        <RecordRow
          name={s().prompt}
          longName
          flags={[desktop() && standing(s())]}
          meta={
            // A phone's flag shares the line under the name, and the detail wraps rather than cutting off.
            <span class="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <Show when={!desktop() && standing(s())}>
                {(flag) => <Chip size="sm">{flag()}</Chip>}
              </Show>
              <span class={["min-w-0", desktop() && "truncate"]}>{line()}</span>
            </span>
          }
          wrapMeta={!desktop()}
          onOpen={props.onEdit}
          trailing={
            <div class="flex shrink-0 items-center">
              <Show when={desktop()}>
                <MoveButtons label="Shot" move={props.move} />
              </Show>
              <Grip drag={props.drag} />
            </div>
          }
          menu={() => shotItems(props.storyboard, s(), desktop() ? undefined : props.move)}
        />
      </div>
    </div>
  );
}

/** A shot's still, filling the positioned box that clips it, under the still or clip being made. */
function Still(props: { shot: StoryboardShot }) {
  const busy = () => making(props.shot) || filming(props.shot);
  const id = () => (making(props.shot) ? props.shot.job : props.shot.clipJob)?.id ?? 0;
  const job = useQueueJobs((jobs) => jobs.find((j) => j.id === id()), busy);
  const previews = usePreviews(id, busy);
  return (
    <>
      <Show
        when={props.shot.still}
        fallback={
          <Show when={!making(props.shot)}>
            <span class="absolute inset-0 grid place-items-center text-muted">
              <Icon of={Image} class="size-5" />
            </span>
          </Show>
        }
      >
        {(still) => <Poster src={thumbUrl(still())} class="size-full object-cover" />}
      </Show>
      <Show when={busy()}>
        <GeneratingPreview src={previews()[0]} progress={ready(job)?.progress} />
      </Show>
    </>
  );
}
