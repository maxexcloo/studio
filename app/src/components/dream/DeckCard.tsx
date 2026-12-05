// One Dream card on the stage, judged with Pass, Like (Dream's super like) and Accept, or thrown
// up to accept and down to pass. A pair or set is judged member by member: each verdict applies to
// the member shown and moves to the next, and the card is sent once every member has one; the ⋯
// menu judges them all at once. Undo and Report lead the bar; Animate and the card's menu trail it.
import { useIsFocused } from "expo-router";
import { type ReactNode, useState } from "react";
import type { DreamCard } from "studio-web";

import { DreamMedia } from "@/components/DreamMedia";
import {
  type Choice,
  feedbackOf,
  ISSUES,
  mediaOf,
  memberName,
  titleOf,
  useCardNotes,
  type useDreamActions,
} from "@/data/dream";
import { thumbPath } from "@/data/media";
import { Button } from "@/ui/Button";
import { BarSide, Card, DreamDeck, VerdictButton, Verdicts } from "@/ui/DreamCard";
import { notify, tap } from "@/ui/feedback";
import { Menu } from "@/ui/Menu";
import { StageBar } from "@/ui/Stage";
import { ThrowCard } from "@/ui/ThrowCard";

import { CardDetails } from "./CardDetails";
import { cardMenu } from "./cardMenu";
import DreamAsk from "./DreamAsk";

const CHOSEN: Record<Choice, string> = { keep: "Accepted", like: "Liked", pass: "Passed" };

type Props = {
  actions: ReturnType<typeof useDreamActions>;
  canUndo: boolean;
  card: DreamCard;
  next?: DreamCard;
  onDecided: () => void;
  onUndo: () => void;
  /** The space's tabs and menu, between the card and its bar. */
  tabs: ReactNode;
};

export function DeckCard({ actions, canUndo, card, next, onDecided, onUndo, tabs }: Props) {
  const focused = useIsFocused();
  const members = mediaOf(card);
  const several = members.length > 1;
  const [shown, setShown] = useState(0);
  const [choices, setChoices] = useState<Record<number, Choice>>({});
  const [asking, setAsking] = useState<string>();
  const [detailed, setDetailed] = useState(false);
  const notes = useCardNotes();
  const media = members[Math.min(shown, members.length - 1)];
  const name = several ? ` ${memberName(card, shown)}` : "";

  const send = (choice: Choice | Record<number, Choice>, reason?: string) => {
    // Accept's success haptic waits for Studio to keep the media.
    const keeps = choice === "keep" || choice === "like";
    actions.verdict.mutate(
      { body: feedbackOf(card, choice, reason), card },
      { onSuccess: () => keeps && notify("Accepted") },
    );
    onDecided();
  };

  /** Judges the member shown, or the whole card when it holds one result. */
  const judge = (choice: Choice, reason?: string) => {
    tap();
    if (!several || media === undefined) return send(choice, reason);
    const next = { ...choices, [media]: choice };
    const open = members.findIndex((id) => next[id] === undefined);
    if (open === -1) return send(next, reason);
    setChoices(next);
    setShown(open);
  };

  const undo = () => {
    const chosen = members.filter((id) => choices[id] !== undefined);
    if (chosen.length === 0) return onUndo();
    tap();
    const last = chosen.at(-1)!;
    const { [last]: _, ...rest } = choices;
    setChoices(rest);
    setShown(members.indexOf(last));
  };

  const progress = members
    .map((id, index) =>
      choices[id] ? `${memberName(card, index)} ${CHOSEN[choices[id]]}` : undefined,
    )
    .filter(Boolean)
    .join(" · ");
  const title =
    card.format === "set" ? `Set of ${members.length} · ${titleOf(card)}` : titleOf(card);
  const under = next && mediaOf(next)[0];

  return (
    <>
      <DreamDeck under={under === undefined ? undefined : thumbPath({ id: under })}>
        <ThrowCard
          keyboard={focused}
          onThrow={(direction) => judge(direction === "up" ? "keep" : "pass")}
          stamps={{ down: "Pass", up: "Accept" }}
        >
          <Card
            reason={progress || card.reason}
            title={title}
            versions={
              several
                ? { onShow: setShown, shown, thumbs: members.map((id) => thumbPath({ id })) }
                : undefined
            }
          >
            {media !== undefined && <DreamMedia id={media} kind={card.kind} />}
          </Card>
        </ThrowCard>
      </DreamDeck>
      {tabs}
      <StageBar>
        <BarSide>
          <Button
            disabled={!canUndo && Object.keys(choices).length === 0}
            icon="undo"
            iconOnly
            label="Undo"
            onPress={undo}
            size="lg"
            variant="plain"
          />
          <Menu
            actions={ISSUES.map((issue) => ({
              key: issue,
              onPress: () => {
                if (media === undefined) return;
                actions.report.mutate({ issue, media }, { onSuccess: () => notify("Reported") });
              },
              title: issue,
            }))}
            icon="flag"
            label="Report"
            size="lg"
          />
        </BarSide>
        <Verdicts>
          <VerdictButton
            icon="pass"
            label={`Pass${name}`}
            onPress={() => judge("pass")}
            tone="danger"
          />
          <VerdictButton
            icon="like"
            label={`Like${name}`}
            onPress={() => judge("like")}
            tone="accent"
          />
          <VerdictButton
            icon="check"
            label={`Accept${name}`}
            onPress={() => judge("keep")}
            tone="success"
            variant="prominent"
          />
        </Verdicts>
        <BarSide trail>
          <Button
            disabled={!actions.canAnimate || card.kind !== "image" || media === undefined}
            icon="video"
            iconOnly
            label="Animate"
            onPress={() =>
              media !== undefined &&
              actions.animate(card, media, () => notify("Animating", "success"))
            }
            size="lg"
            variant="plain"
          />
          <Menu
            actions={cardMenu({
              ask: setAsking,
              card,
              details: () => setDetailed(true),
              judgeAll: (choice, reason) => (tap(), send(choice, reason)),
              judgeShown: judge,
              more: () => {
                actions.more.mutate(card);
                onDecided();
              },
              variations: (count) => {
                actions.variations.mutate(
                  { card, count },
                  { onSuccess: () => notify("Variations queued", "success") },
                );
                onDecided();
              },
              writeNotes: (text) => notes.mutate({ card, text }),
            })}
            icon="more"
            label="Card"
            size="lg"
          />
        </BarSide>
      </StageBar>
      {detailed && <CardDetails card={card} onClose={() => setDetailed(false)} />}
      {asking && (
        <DreamAsk key={asking} card={card} onClose={() => setAsking(undefined)} question={asking} />
      )}
    </>
  );
}
