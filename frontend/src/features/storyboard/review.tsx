import { Pencil } from "lucide";
import { createMemo, createSignal, Show } from "solid-js";

import { displayUrl, fileUrl, placeholderUrl } from "../../api/media";
import type { StoreMedia, StoryboardShot, StoryboardStoryboard } from "../../api/types.gen";
import { openReport } from "../../app/openers/report";
import { warmImages } from "../../app/pages/warm-images";
import { useOpenViewer } from "../../app/viewer/viewer-link";
import { onAccountReset } from "../../lib/saved/account-reset";
import { duration } from "../../lib/values/format";
import { isAdmin, useMe } from "../../queries/account/settings";
import { useRating, useShownItems } from "../../queries/media/media";
import { NamedAction } from "../../ui/bars/action-bar";
import { DeckActions } from "../../ui/deck/deck-actions";
import { CardFace, type DeckMedia, FullScreen } from "../../ui/deck/deck-card";
import { createDeck, DeckFrame, type FaceState } from "../../ui/deck/deck-frame";
import type { Fling } from "../../ui/deck/deck-swipe";
import { EachOpening } from "../../ui/layers/opening";
import { Empty, LoadingState } from "../../ui/marks/empty";
import { Icon } from "../../ui/marks/icon";
import { DeckUndo } from "../gallery/review/deck-undo";
import { plainModelName } from "../items/facts/facts";
import { ReviewDetails } from "../viewer/details/review-details";
import { Header } from "./header";
import { nameOf } from "./menu";
import { useApproveStills, useMakeStills } from "./queries";
import { ShotForm } from "./shot-form";
import { approvedOf, making, unseen } from "./stills";

type Verdict = "approve" | "like" | "redo";
const VERDICTS: Record<Fling, Verdict> = { right: "approve", left: "redo", down: "like" };
const FLINGS: Record<Verdict, Fling> = { approve: "right", redo: "left", like: "down" };

/** A shot whose still waits, by that still, so another in its place is another card. */
type Card = { id: number; shot: StoryboardShot; media: StoreMedia };

/** Each storyboard's order dealt, so coming back from the viewer finds the same card on top. */
const dealt = new Map<number, number[]>();
onAccountReset(() => dealt.clear());

const deckMedia = (m: StoreMedia): DeckMedia => ({
  kind: m.kind,
  title: m.title,
  width: m.width,
  height: m.height,
  still: displayUrl(m),
  placeholder: placeholderUrl(m),
  clip: fileUrl(m),
});

/**
 * A storyboard's stills waiting to be looked at, dealt through the shared deck: Approve keeps one,
 * Like keeps and likes it, and Redo makes another, which joins the end of the deck.
 */
export function Review(props: { storyboard: StoryboardStoryboard; back: () => void }) {
  const me = useMe();
  const approve = useApproveStills(),
    make = useMakeStills(),
    rating = useRating();
  const openViewer = useOpenViewer();
  const [editing, setEditing] = createSignal<{ shot: StoryboardShot }>();
  const shots = () => props.storyboard.shots ?? [];
  // Judged cards leave at once, ahead of Studio's answer.
  const [judged, setJudged] = createSignal<ReadonlySet<number>>(new Set());
  const [approved, setApproved] = createSignal<{ card: Card; liked: boolean }[]>([]);
  const [revived, setRevived] = createSignal<{ id: number; liked: boolean }>();
  const mark = (id: number, on: boolean) =>
    setJudged((was) => new Set(on ? [...was, id] : [...was].filter((x) => x !== id)));

  const waiting = createMemo(() => shots().filter((s) => unseen(s) && !judged().has(s.still!.id)));
  // The order dealt holds, so a still made again meanwhile never takes the top card's place.
  const order = createMemo(() => {
    const now = waiting().map((s) => s.still!.id);
    const back = revived()?.id;
    const was = dealt.get(props.storyboard.id) ?? [];
    const all = [...was, ...now.filter((id) => !was.includes(id))];
    dealt.set(props.storyboard.id, all);
    const here = all.filter((id) => now.includes(id));
    return back !== undefined && here.includes(back)
      ? [back, ...here.filter((id) => id !== back)]
      : here;
  });
  const items = useShownItems(order);
  const cards = createMemo((): Card[] =>
    order().flatMap((id) => {
      const shot = waiting().find((s) => s.still!.id === id);
      const media = items.data?.find((m) => m.id === id);
      return shot && media ? [{ id, shot, media }] : [];
    }),
  );
  const card = () => cards()[0];

  const deck = createDeck<Card>({
    cards,
    active: () => true,
    warm: (ahead) =>
      warmImages(
        ahead.map((c) => displayUrl(c.media)),
        true,
      ),
    revive: (id) => (revived()?.id === id ? revived()?.liked : undefined),
  });
  const judge = (verdict: Verdict) => {
    const c = card();
    if (!c) return;
    const { id } = props.storyboard;
    const liked = deck.fly(FLINGS[verdict]) || verdict === "like";
    mark(c.id, true);
    if (verdict === "redo")
      return void make.mutate({ id, shots: [c.shot.id] }).catch(() => mark(c.id, false));
    const done = { card: c, liked: liked && c.media.verdict !== "star" };
    setApproved((all) => [...all, done]);
    if (done.liked) rating.star(c.media);
    approve.mutate({ id, stills: [c.id] }).catch(() => {
      setApproved((all) => all.filter((x) => x !== done));
      mark(c.id, false);
    });
  };
  const undo = () => {
    const last = approved().at(-1);
    if (!last) return;
    const { card: c, liked } = last;
    setApproved((all) => all.slice(0, -1));
    if (liked) rating.star({ ...c.media, verdict: "star" });
    setRevived({ id: c.id, liked });
    approve
      .mutate({ id: props.storyboard.id, stills: [c.id], withdraw: true })
      // Withdrawn by now, so the card waits again.
      .then(
        () => mark(c.id, false),
        () => setApproved((all) => [...all, last]),
      );
  };
  const zoom = () => {
    const c = card();
    if (c) openViewer(c.media, order());
  };

  const face = (c: () => Card, { top, shared }: FaceState) => {
    const shown = createMemo(() => deckMedia(c().media));
    const at = () => shots().findIndex((s) => s.id === c().shot.id) + 1;
    const model = () =>
      isAdmin(me) ? c().media.modelName : plainModelName(c().media.modelName ?? "");
    return (
      <CardFace
        {...shared}
        media={shown()}
        title={`Shot ${at()} · ${c().shot.prompt}`}
        caption={[model(), duration(c().shot.length), c().shot.camera].filter(Boolean).join(" · ")}
      >
        <Show when={top()}>
          <FullScreen alone={deck.bare()} controls={deck.controls()} onToggle={deck.toggleBare} />
        </Show>
      </CardFace>
    );
  };

  return (
    <>
      <Header title={nameOf(props.storyboard)} summary={approvedOf(shots())} back={props.back}>
        <DeckUndo run={approved().length ? undo : undefined} />
      </Header>
      <DeckFrame
        approval
        deck={deck}
        empty={
          <Show
            when={waiting().length || shots().some(making)}
            fallback={
              <Empty>
                {shots().every((s) => s.approved) ? "All Approved" : "No Stills to Review"}
              </Empty>
            }
          >
            <LoadingState label={waiting().length ? "Loading Stills" : "Making Stills"} />
          </Show>
        }
        face={face}
        onFling={(to) => judge(VERDICTS[to])}
        covered={!!editing()}
        hasDetails
        sheet={
          <ReviewDetails
            open={deck.details()}
            onOpenChange={deck.setDetails}
            media={card()?.media}
            onReport={() => {
              const c = card();
              if (c) openReport(c.media);
            }}
          />
        }
        bar={
          <DeckActions
            approval
            wide
            tools={
              <NamedAction
                label="Edit Shot"
                icon={<Icon of={Pencil} />}
                onClick={() => setEditing({ shot: card()!.shot })}
              />
            }
            disabled={!card()}
            liked={deck.liked()}
            canUndo={!!approved().length}
            onUndo={undo}
            like={() => judge("like")}
            dislike={() => judge("redo")}
            accept={() => judge("approve")}
          />
        }
        zoom={zoom}
        keys={{
          accept: () => judge("approve"),
          like: () => judge("like"),
          dislike: () => judge("redo"),
          undo,
          canZoom: () => !!card(),
        }}
      />
      <EachOpening of={editing()} onClose={() => setEditing(undefined)}>
        {({ shot }, opening) => <ShotForm {...opening} storyboard={props.storyboard} shot={shot} />}
      </EachOpening>
    </>
  );
}
