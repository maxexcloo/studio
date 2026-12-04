import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { Composer } from "@/core";
import { BottomBar, Button, Icon, IconButton, Menu, Surface, TopBar } from "@/kit";

import { CardView } from "./CardView";
import { describe, type Status, useDream } from "./engine";
import { Notice } from "./Notice";
import { type SheetId, Sheets } from "./Sheets";

import styles from "./ImagineSpace.module.css";

const PREVIEWS: { id: "exploring" | "learning" | Status; label: string }[] = [
  { id: "learning", label: "Learning" },
  { id: "exploring", label: "Exploring" },
  { id: "paused", label: "Dream Off" },
  { id: "quota", label: "Quota Reached" },
  { id: "failed", label: "Failed" },
  { id: "offline", label: "Offline" },
];
/** Slides either side of the current one that render, so neighbours are decoded on arrival. */
const WINDOW = 2;

/**
 * Dream as an auto mode inside Imagine. Your prompt is the idea; with Dream on, Imagine keeps
 * adding pieces around it below the current one while you react. Swipe up to move on; a verdict
 * moves on by itself. A new prompt re-centres Dream on the new idea.
 */
export default function ImagineSpace() {
  const dream = useDream();
  const [sheet, setSheet] = useState<SheetId>();
  const feed = useRef<HTMLDivElement>(null);
  const target = useRef<number>(undefined);
  const on = dream.state !== "paused";
  const slides = dream.stream.length + 1;
  const { setIndex } = dream;

  // The current slide is the one filling most of the feed; the browser reports it, no scroll math.
  useEffect(() => {
    const root = feed.current;
    if (!root) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) setIndex(Number((entry.target as HTMLElement).dataset.index));
        }
      },
      { root, threshold: 0.6 },
    );
    for (const slide of root.children) observer.observe(slide);
    return () => observer.disconnect();
  }, [slides, setIndex]);

  useLayoutEffect(() => {
    const root = feed.current;
    if (!root || target.current === undefined) return;
    root.scrollTo({ behavior: "smooth", top: target.current * root.clientHeight });
    target.current = undefined;
  });

  const verdictAndNext: typeof dream.verdict = (card, outcome) => {
    dream.verdict(card, outcome);
    target.current = dream.stream.indexOf(card) + 1;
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
          <Composer
            label="Prompt"
            onSubmit={(prompt) => {
              dream.create(prompt);
              target.current = dream.index + 1;
            }}
            options={
              <>
                <Button icon="dream" onPress={on ? dream.pause : dream.resume}>
                  {on ? "Dream On" : "Dream Off"}
                </Button>
                <Button>Image</Button>
                <Button>Square</Button>
              </>
            }
            placeholder={on ? "Steer Dream with a new idea" : "Describe what to make"}
          />
        </BottomBar>
      }
      edgeToEdge
      label="Imagine"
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
              <IconButton icon="more" label="Imagine Menu" tone="media" />
            </Menu>
          }
          leading={
            <IconButton
              icon={on ? "pause" : "dream"}
              label={on ? "Turn Dream Off" : "Turn Dream On"}
              onPress={on ? dream.pause : dream.resume}
              tone="media"
            />
          }
          title="Imagine"
          tone="media"
        />
      }
    >
      <div className={styles.space}>
        <div aria-label="Iterations" className={styles.feed} ref={feed} role="region">
          {dream.stream.map((card, position) => {
            const outcome = dream.verdicts[card.id];
            return (
              <div className={styles.slide} data-index={position} key={card.id}>
                {Math.abs(position - dream.index) <= WINDOW && (
                  <>
                    <CardView
                      active={position === dream.index}
                      card={card}
                      onVerdict={(next) => verdictAndNext(card, next)}
                    />
                    {outcome && (
                      <span className={styles.verdict} data-type={outcome.type}>
                        <Icon name="check" size="small" />
                        {describe(outcome)}
                      </span>
                    )}
                  </>
                )}
              </div>
            );
          })}
          <div className={styles.slide} data-index={dream.stream.length} data-end>
            <Notice dream={dream} variant="page" />
          </div>
        </div>
        <div className={styles.status}>
          <button className={styles.pill} onClick={() => setSheet("taste")} type="button">
            <Icon name="dream" size="small" />
            <span data-toast={dream.toast ? "" : undefined} key={dream.toast?.id}>
              {dream.toast?.text ??
                (on ? `${dream.phase} · ${dream.made} of ${dream.limit} today` : "Dream is off")}
            </span>
          </button>
          {dream.canUndo && (
            <Button onPress={dream.undo} variant="plain">
              Undo
            </Button>
          )}
        </div>
        {["failed", "offline", "quota"].includes(dream.state) && dream.ahead > 0 && (
          <div className={styles.notice}>
            <Notice dream={dream} variant="inline" />
          </div>
        )}
      </div>
      <Sheets dream={dream} onClose={() => setSheet(undefined)} open={sheet} />
    </Surface>
  );
}
