import { MessageSquare, Pencil, Plus, Sparkles } from "lucide";
import { createSignal, For, Show } from "solid-js";

import type { StoryboardShot, StoryboardStoryboard } from "../../api/types.gen";
import { storyboardKeys } from "../../data/plugins/storyboard/queries";
import { duration } from "../../lib/format";
import { useAskChat } from "../../lib/handover";
import { useAppNavigate } from "../../lib/navigate";
import { desktop } from "../../lib/viewport";
import { noop } from "../../queries/client";
import { hasPlugin, patchCached, useMe } from "../../queries/settings";
import { useMakeStills, useOrderShots, useWriteShots } from "../../queries/storyboard";
import { Button } from "../../ui/button";
import { Empty, LoadingState } from "../../ui/empty";
import { RecordRow } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { LongText } from "../../ui/long-text";
import { Menu, type MenuItem, MoreButton } from "../../ui/menu";
import { Page } from "../../ui/page";
import { createReorder, type Drag, Grip, type MoveActions, MoveButtons } from "../../ui/reorder";
import { Toolbar } from "../../ui/toolbar";
import { ratio } from "../composer/profile";
import { useOpenViewer } from "../viewer/link";
import { StoryboardForm, type StoryboardDraft } from "./form";
import { Header, lengthOf } from "./header";
import { nameOf, useDeleteItem, useShotItems } from "./menu";
import { ShotForm } from "./shot-form";
import { Still } from "./still";
import { approvedOf, making, nextStep, unseen } from "./stills";
import { WriteShots } from "./write";

const names = (people: { name: string }[] | null) => (people ?? []).map((c) => c.name).join(", ");

/** Where a shot's still stands, for its row. */
const standing = (s: StoryboardShot) =>
  making(s)
    ? "Making"
    : s.approved
      ? "Approved"
      : s.job?.status === "failed"
        ? "Failed"
        : s.stale && "Out of Date";

/**
 * One storyboard: its brief and its shots in playing order, to write, edit and rearrange, then a
 * still of each to make and approve. One filled button is what it needs next.
 */
export function Board(props: { storyboard: StoryboardStoryboard; back: () => void }) {
  const me = useMe();
  const navigate = useAppNavigate(),
    openViewer = useOpenViewer();
  const askChat = useAskChat();
  const deleteItem = useDeleteItem();
  const write = useWriteShots();
  const move = useOrderShots();
  const make = useMakeStills();
  const b = () => props.storyboard;
  const shots = () => b().shots ?? [];
  const seconds = () => shots().reduce((sum, s) => sum + s.seconds, 0);
  const [draft, setDraft] = createSignal<StoryboardDraft>();
  const [editing, setEditing] = createSignal<{ shot?: StoryboardShot }>();
  const [asking, setAsking] = createSignal(false);
  // Its write goes on through a reload, so Studio says whether one is under way.
  const writing = () => write.isPending || b().writing;
  const writes = () => hasPlugin(me, "chat") && !!me.data?.access.features?.promptAssistant;

  const step = () => nextStep(shots());
  const pictured = () => shots().some((s) => s.still || s.job);
  const summary = () => {
    return [lengthOf(shots().length, seconds()), pictured() && approvedOf(shots())]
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
  const stills = () => shots().flatMap((s) => s.still?.id ?? []);
  const items = (): MenuItem[] => [
    {
      label: "Edit",
      icon: <Icon of={Pencil} />,
      onSelect: () => {
        const { id, title, brief, characters, aspect, imageModel } = b();
        setDraft({
          id,
          title,
          brief,
          characters: (characters ?? []).map((c) => c.id),
          aspect,
          imageModel,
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
          <Show when={names(b().characters)}>
            {(cast) => <p class="text-sm text-muted">{cast()}</p>}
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
                <Show when={!writing() && step() === "make" && shots().some(unseen)}>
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
                    <Show when={step() === "make" || step() === "wait"}>
                      <Button
                        title="Make a still for each shot without one"
                        pending={make.isPending || step() === "wait"}
                        onClick={() => void make.mutate({ id: b().id }).catch(noop)}
                      >
                        Make Stills
                      </Button>
                    </Show>
                    <Show when={step() === "review"}>
                      <Button title="Approve or redo each still" onClick={review}>
                        Review
                      </Button>
                    </Show>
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
                      onStill={() => openViewer({ id: s().still!.id, kind: "image" }, stills())}
                    />
                  )}
                </For>
              </div>
            </Show>
          </Show>
        </Page>
      </div>
      <StoryboardForm from={draft()} onClose={() => setDraft(undefined)} />
      <ShotForm storyboard={b().id} editing={editing()} onClose={() => setEditing(undefined)} />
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

/** A shot: its still, which opens in the viewer, then its words, which open its form. */
function Row(props: {
  storyboard: StoryboardStoryboard;
  shot: StoryboardShot;
  number: number;
  /** The storyboard has stills, so every row keeps a place for one. */
  pictured: boolean;
  drag: Drag;
  move: MoveActions;
  onEdit: () => void;
  onStill: () => void;
}) {
  const shotItems = useShotItems();
  const s = () => props.shot;
  const still = "relative my-2 w-16 shrink-0 overflow-hidden rounded-sm bg-shade md:w-24";
  const shape = () => ({ "aspect-ratio": Math.max(1, ratio(props.storyboard.aspect)) });
  const failed = () => s().job?.status === "failed" && s().job!.error;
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
            aria-label={`Open Still ${props.number}`}
            title="Open Still"
            onClick={() => props.onStill()}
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
          flags={[standing(s())]}
          meta={
            failed() ||
            [duration(s().seconds), s().camera, names(s().characters)].filter(Boolean).join(" · ")
          }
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
