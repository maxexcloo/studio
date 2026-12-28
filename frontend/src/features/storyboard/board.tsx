import { useNavigate } from "@solidjs/router";
import { MessageSquare, Pencil, Plus, Sparkles } from "lucide";
import { createSignal, For, Show } from "solid-js";

import type { StoryboardShot, StoryboardStoryboard } from "../../api/types.gen";
import { storyboardKeys } from "../../data/plugins/storyboard/queries";
import { duration } from "../../lib/format";
import { setHandover } from "../../lib/handover";
import { noop } from "../../queries/client";
import { hasPlugin, patchCached, useMe } from "../../queries/settings";
import { useOrderShots, useWriteShots } from "../../queries/storyboard";
import { Button } from "../../ui/button";
import { Empty, LoadingState } from "../../ui/empty";
import { RecordRow } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { LongText } from "../../ui/long-text";
import { Menu, type MenuItem, MoreButton } from "../../ui/menu";
import { Page } from "../../ui/page";
import { createReorder, Grip, MoveButtons } from "../../ui/reorder";
import { Toolbar } from "../../ui/toolbar";
import { StoryboardForm, type StoryboardDraft } from "./form";
import { Header, lengthOf } from "./header";
import { nameOf, useDeleteItem } from "./menu";
import { ShotForm } from "./shot-form";
import { WriteShots } from "./write";

const names = (people: { name: string }[] | null) => (people ?? []).map((c) => c.name).join(", ");

/** One storyboard: its brief and its shots in playing order, to write, edit and rearrange. */
export function Board(props: { storyboard: StoryboardStoryboard; back: () => void }) {
  const me = useMe();
  const navigate = useNavigate();
  const deleteItem = useDeleteItem();
  const write = useWriteShots();
  const move = useOrderShots();
  const b = () => props.storyboard;
  const shots = () => b().shots ?? [];
  const seconds = () => shots().reduce((sum, s) => sum + s.seconds, 0);
  const [draft, setDraft] = createSignal<StoryboardDraft>();
  const [editing, setEditing] = createSignal<{ shot?: StoryboardShot }>();
  const [asking, setAsking] = createSignal(false);
  // Its write goes on through a reload, so Studio says whether one is under way.
  const writing = () => write.isPending || b().writing;
  const writes = () => hasPlugin(me, "chat") && !!me.data?.access.features?.promptAssistant;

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

  const items = (): MenuItem[] => [
    {
      label: "Edit",
      icon: <Icon of={Pencil} />,
      onSelect: () => {
        const { id, title, brief, characters } = b();
        setDraft({ id, title, brief, characters: (characters ?? []).map((c) => c.id) });
      },
    },
    ...(hasPlugin(me, "chat")
      ? [
          {
            label: "Chat About This",
            icon: <Icon of={MessageSquare} />,
            onSelect: () => {
              const { id, title, brief } = b();
              setHandover({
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
              navigate("/chat");
            },
          },
        ]
      : []),
    deleteItem(b(), props.back),
  ];
  return (
    <>
      <Header title={nameOf(b())} summary={lengthOf(shots().length, seconds())} back={props.back}>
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
              <Button variant="secondary" disabled={writing()} onClick={() => setEditing({})}>
                <Icon of={Plus} />
                New Shot
              </Button>
            }
            primary={
              <Show when={writes()}>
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
                    <div role="listitem" data-order={i()}>
                      <RecordRow
                        name={s().prompt}
                        lead={
                          <span class="w-5 shrink-0 text-sm text-muted tabular-nums">
                            {i() + 1}
                          </span>
                        }
                        meta={[duration(s().seconds), s().camera, names(s().characters)]
                          .filter(Boolean)
                          .join(" · ")}
                        onOpen={() => setEditing({ shot: s() })}
                        trailing={
                          <div class="flex shrink-0 items-center">
                            <MoveButtons
                              label="Shot"
                              move={{
                                canUp: i() > 0,
                                canDown: i() < rows().length - 1,
                                onUp: () => swap(i(), i() - 1),
                                onDown: () => swap(i(), i() + 1),
                              }}
                            />
                            <Grip drag={reorder.drag(String(s().id))} />
                          </div>
                        }
                      />
                    </div>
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
