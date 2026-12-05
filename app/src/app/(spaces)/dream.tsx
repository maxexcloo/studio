// Dream: one card at a time on a black stage, judged with Pass, Like and Accept or thrown up to
// accept and down to pass. Undo and Flag lead the action bar; Animate and the Dream menu (questions
// for Radiance chat about the card, then Pause) trail it.
import { useIsFocused } from "expo-router";
import { lazy, Suspense, useState } from "react";
import { StyleSheet, View } from "react-native";
import type { DreamCard } from "studio-web";

import { DreamMedia } from "@/components/DreamMedia";
import {
  FLAGS,
  mediaOf,
  titleOf,
  useDeck,
  useDreamActions,
  useDreamOff,
  type Verdict,
} from "@/data/dream";
import { thumbPath } from "@/data/media";
import { Button } from "@/ui/Button";
import { BarSide, Card, DreamDeck, VerdictButton, Verdicts } from "@/ui/DreamCard";
import { Empty } from "@/ui/Empty";
import { notify, prompt, tap } from "@/ui/feedback";
import { Menu } from "@/ui/Menu";
import { Stage, StageBar } from "@/ui/Stage";
import { ThrowCard } from "@/ui/ThrowCard";
import type { EmptyProps } from "@/ui/types";

const DreamAsk = lazy(() => import("@/components/DreamAsk"));

/** Questions the Dream menu offers about the card on screen. */
const QUESTIONS = ["Why This Card?", "What Would Make It Better?"];

function Waiting(props: EmptyProps) {
  return (
    <Stage>
      <View style={styles.waiting}>
        <Empty {...props} icon="dream" />
      </View>
    </Stage>
  );
}

export default function Dream() {
  const focused = useIsFocused();
  const off = useDreamOff();
  const enabled = off === undefined;
  const { cards, current, failed, next, pending, state } = useDeck(enabled);
  const actions = useDreamActions();
  const [decided, setDecided] = useState<DreamCard[]>([]);
  const [shown, setShown] = useState(0);
  const [asking, setAsking] = useState<{ card: DreamCard; question: string }>();
  const paused = state.data?.paused ?? false;

  if (off === "server") return <Waiting title="Dream is off on this server." />;
  if (off === "account") return <Waiting title="Dream is off for this account." />;
  if (off === "loading") return <Waiting title="Loading Dream." />;
  if (cards.isError || state.isError) {
    const retry = () => void Promise.all([cards.refetch(), state.refetch()]);
    return (
      <Waiting
        action={{ key: "retry", onPress: retry, title: "Retry" }}
        failed
        title="Dream could not load."
      />
    );
  }
  if (!current) {
    if (cards.isPending || state.isPending) return <Waiting title="Loading Dream." />;
    const { error, image } = state.data;
    if (error) return <Waiting failed title={error} />;
    if (paused)
      return (
        <Waiting
          action={{ key: "resume", onPress: () => actions.pause.mutate(false), title: "Resume" }}
          title="Dream is paused."
        />
      );
    if (failed > 0)
      return (
        <Waiting
          action={{ key: "retry", onPress: () => actions.retry.mutate(), title: "Retry" }}
          failed
          title={failed === 1 ? "A dream failed." : `${failed} dreams failed.`}
        />
      );
    if (pending > 0) return <Waiting title="Dreaming up the next card." />;
    if (image.limit > 0 && image.used >= image.limit)
      return <Waiting title="Today’s Dream allowance is used." />;
    return <Waiting title="No dreams yet." />;
  }

  const members = mediaOf(current);
  const showing = members[Math.min(shown, members.length - 1)];
  const judge = (verdict: Verdict) => {
    tap();
    // Accept's success haptic waits for Studio to keep the media.
    actions.verdict.mutate(
      { card: current, verdict },
      { onSuccess: () => verdict === "accept" && notify("Accepted") },
    );
    setDecided([...decided, current]);
    setShown(0);
  };
  const undo = () => {
    const last = decided.at(-1);
    if (!last) return;
    tap();
    actions.undo.mutate(last);
    setDecided(decided.slice(0, -1));
  };
  const animate = () => actions.animate(current, () => notify("Animating", "success"));

  return (
    <Stage>
      <DreamDeck
        under={
          next && mediaOf(next)[0] !== undefined ? thumbPath({ id: mediaOf(next)[0]! }) : undefined
        }
      >
        <ThrowCard
          key={current.id}
          keyboard={focused}
          onThrow={(direction) => judge(direction === "up" ? "accept" : "pass")}
          stamps={{ down: "Pass", up: "Accept" }}
        >
          <Card
            reason={current.reason}
            title={titleOf(current)}
            versions={
              members.length > 1
                ? {
                    onShow: setShown,
                    shown,
                    thumbs: members.slice(0, 2).map((id) => thumbPath({ id })),
                  }
                : undefined
            }
          >
            {showing !== undefined && <DreamMedia id={showing} kind={current.kind} />}
          </Card>
        </ThrowCard>
      </DreamDeck>
      <StageBar>
        <BarSide>
          <Button
            disabled={decided.length === 0}
            icon="undo"
            iconOnly
            label="Undo"
            onPress={undo}
            size="lg"
            variant="plain"
          />
          <Menu
            actions={FLAGS.map((reason) => ({
              key: reason,
              onPress: () => {
                actions.flag.mutate({ card: current, reason });
                judge("pass");
              },
              title: reason,
            }))}
            icon="flag"
            label="Flag"
            size="lg"
          />
        </BarSide>
        <Verdicts>
          <VerdictButton icon="pass" label="Pass" onPress={() => judge("pass")} tone="danger" />
          <VerdictButton icon="like" label="Like" onPress={() => judge("like")} tone="accent" />
          <VerdictButton
            icon="check"
            label="Accept"
            onPress={() => judge("accept")}
            tone="success"
            variant="prominent"
          />
        </Verdicts>
        <BarSide trail>
          <Button
            disabled={!actions.canAnimate || current.kind !== "image"}
            icon="video"
            iconOnly
            label="Animate"
            onPress={animate}
            size="lg"
            variant="plain"
          />
          <Menu
            actions={[
              ...QUESTIONS.map((question) => ({
                icon: "ai" as const,
                key: question,
                onPress: () => setAsking({ card: current, question }),
                title: question,
              })),
              {
                icon: "ai",
                key: "ask",
                onPress: () =>
                  void prompt({
                    confirm: "Ask",
                    placeholder: "Ask about this card",
                    title: "Ask About This Card",
                  }).then((question) => {
                    if (question?.trim()) setAsking({ card: current, question: question.trim() });
                  }),
                title: "Ask…",
              },
              {
                key: "pause",
                onPress: () => actions.pause.mutate(!paused),
                title: paused ? "Resume Dream" : "Pause Dream",
              },
            ]}
            icon="more"
            label="Dream"
            size="lg"
          />
        </BarSide>
      </StageBar>
      {asking && (
        <Suspense>
          <DreamAsk
            key={`${asking.card.id} ${asking.question}`}
            card={asking.card}
            onClose={() => setAsking(undefined)}
            question={asking.question}
          />
        </Suspense>
      )}
    </Stage>
  );
}

const styles = StyleSheet.create({
  waiting: { flex: 1, justifyContent: "center" },
});
