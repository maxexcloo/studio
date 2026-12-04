import { useRef, useState } from "react";

import { BottomBar, Button, IconButton, Menu, Surface, TopBar } from "@/kit";

import { CardView } from "./CardView";
import { type Rating, type Status, useDream } from "./engine";
import { Notice } from "./Notice";
import { type SheetId, Sheets } from "./Sheets";
import { SwipeCard } from "./SwipeCard";

import styles from "./DreamSpace.module.css";

const PREVIEWS: { id: "exploring" | "learning" | Status; label: string }[] = [
  { id: "learning", label: "Learning (First Run)" },
  { id: "exploring", label: "Exploring" },
  { id: "paused", label: "Paused" },
  { id: "quota", label: "Quota Reached" },
  { id: "failed", label: "Failed" },
  { id: "offline", label: "Offline" },
];

const HINTS = {
  pair: { down: { icon: "close", label: "Neither" }, up: { icon: "check", label: "Tie" } },
  set: { down: { icon: "close", label: "Skip Set" }, up: { icon: "check", label: "Next" } },
  single: { down: { icon: "close", label: "Pass" }, up: { icon: "heart", label: "Keep" } },
} as const;

/**
 * Dream as its own space, right of Gallery: one full-screen card at a time. The Pager owns
 * horizontal swipes, so verdicts are vertical: throw a card up to keep it, down to pass.
 */
export default function DreamSpace() {
  const dream = useDream();
  const [sheet, setSheet] = useState<SheetId>();
  const ratings = useRef<Record<string, Rating>>({});
  const card = dream.queue[0];
  const paused = dream.state === "paused";

  const swipe = (direction: "down" | "up") => {
    if (!card) return;
    const up = direction === "up";
    if (card.kind === "single") dream.verdict(card, { type: up ? "keep" : "pass" });
    else if (card.kind === "pair") dream.verdict(card, { type: up ? "tie" : "neither" });
    else {
      const rated = up && Object.keys(ratings.current).length > 0;
      dream.verdict(card, rated ? { ratings: ratings.current, type: "rated" } : { type: "skip" });
    }
    ratings.current = {};
  };

  const onMenu = (id: string) => {
    if (id === "settings" || id === "taste") setSheet(id);
    else if (id === "undo") dream.undo();
    else dream.preview(id as (typeof PREVIEWS)[number]["id"]);
  };

  return (
    <Surface
      bottom={
        <BottomBar tone="media">
          <div className={styles.footer}>
            <button className={styles.status} onClick={() => setSheet("taste")} type="button">
              <strong data-toast={dream.toast ? "" : undefined} key={dream.toast?.id}>
                {dream.toast?.text ?? dream.phase}
              </strong>
              <span>
                {dream.made} of {dream.limit} today · {dream.kept} kept
                {dream.making ? " · making the next one" : ""}
              </span>
            </button>
            <Button isDisabled={!dream.canUndo} onPress={dream.undo} variant="plain">
              Undo
            </Button>
          </div>
        </BottomBar>
      }
      edgeToEdge
      label="Dream"
      top={
        <TopBar
          actions={
            <Menu
              actions={[
                { icon: "settings", id: "settings", label: "Dream Settings" },
                { icon: "sparkle", id: "taste", label: "Learnt From You" },
                { id: "undo", label: "Undo Last Verdict" },
                ...PREVIEWS.map((preview, index) => ({
                  id: preview.id,
                  label: `Preview: ${preview.label}`,
                  section: index === 0,
                })),
              ]}
              onAction={onMenu}
            >
              <IconButton icon="more" label="Dream Menu" tone="media" />
            </Menu>
          }
          leading={
            <IconButton
              icon={paused ? "dream" : "pause"}
              label={paused ? "Resume Dream" : "Pause Dream"}
              onPress={paused ? dream.resume : dream.pause}
              tone="media"
            />
          }
          title="Dream"
          tone="media"
        />
      }
    >
      <div className={styles.stream}>
        {card ? (
          <SwipeCard
            hints={HINTS[card.kind]}
            key={card.id}
            label={`${card.reason}: ${card.idea}`}
            onSwipe={swipe}
          >
            <div className={styles.card}>
              <CardView
                active
                card={card}
                onRatingsChange={(next) => (ratings.current = next)}
                onVerdict={(outcome) => {
                  dream.verdict(card, outcome);
                  ratings.current = {};
                }}
              />
            </div>
          </SwipeCard>
        ) : (
          <div className={styles.empty}>
            <Notice dream={dream} variant="page" />
          </div>
        )}
        {card && dream.state !== "dreaming" && (
          <div className={styles.notice}>
            <Notice dream={dream} variant="inline" />
          </div>
        )}
      </div>
      <Sheets dream={dream} onClose={() => setSheet(undefined)} open={sheet} />
    </Surface>
  );
}
