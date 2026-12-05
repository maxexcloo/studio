import { Image } from "expo-image";
// Dream: one card at a time on a black stage, judged with Pass, Like and Accept or thrown up to
// accept and down to pass. Undo and Flag lead the action bar; Animate and the Dream menu trail it.
import { useIsFocused } from "expo-router";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { type DreamCard, mediaSource } from "studio-web";

import { DreamMedia } from "@/components/DreamMedia";
import {
  FLAGS,
  mediaOf,
  titleOf,
  useDeck,
  useDreamActions,
  useDreamEnabled,
  type Verdict,
} from "@/data/dream";
import { thumbPath } from "@/data/media";
import { stage, type } from "@/theme";
import { Button } from "@/ui/Button";
import { Empty } from "@/ui/Empty";
import { notify, tap } from "@/ui/feedback";
import { useInsets } from "@/ui/insets";
import { Menu } from "@/ui/Menu";
import { Stage, StageBar } from "@/ui/Stage";
import { ThrowCard } from "@/ui/ThrowCard";
import type { ButtonProps, EmptyProps } from "@/ui/types";

function Choice({ label, onPress, ...button }: ButtonProps & { label: string }) {
  return (
    <View style={styles.choice}>
      <Button {...button} iconOnly label={label} onPress={onPress} shape="circle" size="xl" />
      <Text style={[styles.choiceLabel, button.variant === "prominent" && { color: stage.text }]}>
        {label}
      </Text>
    </View>
  );
}

/** The card's caption: title, Dream's reason and, for a set, its members to switch between. */
function Caption({
  card,
  onShow,
  shown,
}: {
  card: DreamCard;
  onShow: (i: number) => void;
  shown: number;
}) {
  const members = mediaOf(card);
  return (
    <View style={styles.caption}>
      <View style={styles.captionText}>
        <Text numberOfLines={1} style={styles.title}>
          {titleOf(card)}
        </Text>
        <Text numberOfLines={1} style={styles.reason}>
          {card.reason}
        </Text>
      </View>
      {members.length > 1 &&
        members.slice(0, 2).map((id, index) => (
          <Pressable
            accessibilityLabel={`Show ${index + 1}`}
            key={id}
            onPress={() => onShow(index)}
            style={[styles.version, index === shown && styles.versionShown]}
          >
            <Image source={mediaSource(thumbPath({ id }))} style={StyleSheet.absoluteFill} />
          </Pressable>
        ))}
    </View>
  );
}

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
  const insets = useInsets();
  const focused = useIsFocused();
  const enabled = useDreamEnabled();
  const { cards, current, failed, next, pending, state } = useDeck(enabled);
  const actions = useDreamActions();
  const [decided, setDecided] = useState<DreamCard[]>([]);
  const [shown, setShown] = useState(0);
  const paused = state.data?.paused ?? false;

  if (!enabled) return <Waiting title="Dream is off for this account." />;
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
      <View style={[styles.stage, { paddingTop: insets.top + 12 }]}>
        {next && mediaOf(next)[0] !== undefined && (
          <View style={[styles.card, styles.under, { top: insets.top + 12 }]}>
            <Image
              contentFit="cover"
              source={mediaSource(thumbPath({ id: mediaOf(next)[0]! }))}
              style={styles.media}
            />
          </View>
        )}
        <ThrowCard
          key={current.id}
          keyboard={focused}
          onThrow={(direction) => judge(direction === "up" ? "accept" : "pass")}
          stamps={{ down: "Pass", up: "Accept" }}
        >
          <View style={styles.card}>
            <View style={styles.media}>
              {showing !== undefined && <DreamMedia id={showing} kind={current.kind} />}
            </View>
            <Caption card={current} onShow={setShown} shown={shown} />
          </View>
        </ThrowCard>
      </View>
      <StageBar>
        <View style={styles.side}>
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
        </View>
        <View style={styles.choices}>
          <Choice icon="pass" label="Pass" onPress={() => judge("pass")} tone="danger" />
          <Choice icon="like" label="Like" onPress={() => judge("like")} tone="accent" />
          <Choice
            icon="check"
            label="Accept"
            onPress={() => judge("accept")}
            tone="success"
            variant="prominent"
          />
        </View>
        <View style={[styles.side, styles.trail]}>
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
        </View>
      </StageBar>
    </Stage>
  );
}

const styles = StyleSheet.create({
  caption: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  captionText: { flex: 1, gap: 2 },
  card: {
    backgroundColor: stage.background,
    borderColor: stage.border,
    borderCurve: "continuous",
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    flex: 1,
    overflow: "hidden",
  },
  choice: { alignItems: "center", gap: 4 },
  choiceLabel: { ...type.subheadline, color: stage.muted },
  choices: { flexDirection: "row", gap: 10, justifyContent: "center" },
  media: { flex: 1 },
  reason: { ...type.subheadline, color: stage.muted },
  // Two 44 pt controls and their gap, so the bar keeps one width whatever the sides hold.
  side: { flexDirection: "row", gap: 4, width: 92 },
  stage: {
    alignSelf: "center",
    flex: 1,
    maxWidth: 600,
    paddingBottom: 12,
    paddingHorizontal: 12,
    width: "100%",
  },
  title: { ...type.headline, color: stage.text },
  trail: { justifyContent: "flex-end" },
  under: {
    bottom: 12,
    left: 12,
    opacity: 0.4,
    position: "absolute",
    right: 12,
    transform: [{ scale: 0.96 }],
  },
  version: { borderRadius: 8, height: 40, overflow: "hidden", width: 40 },
  versionShown: { borderColor: stage.text, borderWidth: 2 },
  waiting: { flex: 1, justifyContent: "center" },
});
