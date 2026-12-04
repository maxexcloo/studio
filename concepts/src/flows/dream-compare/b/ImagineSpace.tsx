import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { Composer } from "@/core";
import {
  ACTIONS,
  actionProps,
  BottomBar,
  Button,
  Icon,
  IconButton,
  Menu,
  Surface,
  TopBar,
} from "@/kit";
import { describe } from "@/plugins/dream/cards";
import { CardView } from "@/plugins/dream/CardView";
import { useDream } from "@/plugins/dream/engine";
import { dreamMenu, runDreamMenu } from "@/plugins/dream/menu";
import { Notice, type NoticeCopy, RunButton, summary } from "@/plugins/dream/Notice";
import { type SheetId, Sheets } from "@/plugins/dream/Sheets";

import styles from "./ImagineSpace.module.css";

const IDEA = "Amber Dune at first light";
/** In Imagine, pausing Dream turns the auto mode off. */
const OFF: NoticeCopy = {
  description:
    "Imagine makes only what you ask for. Resumed, Dream keeps adding pieces around your last prompt as you react.",
  title: "Dream Is Paused",
};
const TOGGLE = {
  footer:
    "On, Imagine keeps making pieces around your last prompt while you react. Off, it makes only what you ask for.",
  label: "Dream in Imagine",
};

/** Slides either side of the current one that render, so neighbours are decoded on arrival. */
const WINDOW = 2;

/**
 * Dream as an auto mode inside Imagine. Your prompt is the idea; with Dream on, Imagine keeps
 * adding pieces around it below the current one while you react. Swipe up to move on; a verdict
 * moves on by itself. A new prompt re-centres Dream on the new idea.
 */
export default function ImagineSpace() {
  const dream = useDream({ buffer: 2, idea: IDEA });
  const [sheet, setSheet] = useState<SheetId>();
  const feed = useRef<HTMLDivElement>(null);
  const target = useRef<number>(undefined);
  const on = dream.state !== "paused";
  const slides = dream.stream.length + 1;
  const { index, setIndex } = dream;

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

  // Snapping holds the end slide in view as a piece arrives above it; the piece takes its place.
  useLayoutEffect(() => {
    const root = feed.current;
    if (!root || target.current !== undefined) return;
    if (Math.round(root.scrollTop / root.clientHeight) > index) {
      root.scrollTo({ behavior: "instant", top: index * root.clientHeight });
    }
  }, [slides, index]);

  useLayoutEffect(() => {
    const root = feed.current;
    if (!root || target.current === undefined) return;
    root.scrollTo({ behavior: "smooth", top: target.current * root.clientHeight });
    target.current = undefined;
  });

  return (
    <Surface
      bottom={
        <BottomBar tone="media">
          <Composer
            label="Prompt"
            onSubmit={(prompt) => {
              target.current = dream.create(prompt);
            }}
            options={
              <>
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
            <Menu actions={dreamMenu} onAction={(id) => runDreamMenu(id, dream, setSheet)}>
              <IconButton {...actionProps("more")} tone="media" />
            </Menu>
          }
          leading={<RunButton dream={dream} tone="media" />}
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
                      onVerdict={(next) => {
                        target.current = dream.verdict(card, next);
                      }}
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
            <Notice dream={dream} paused={OFF} />
          </div>
        </div>
        <div className={styles.status}>
          <button className={styles.pill} onClick={() => setSheet("taste")} type="button">
            <Icon name="dream" size="small" />
            <span>
              {summary(dream)} · {dream.made} of {dream.limit} today
            </span>
          </button>
          {dream.canUndo && (
            <Button icon={ACTIONS.undo.icon} onPress={() => dream.undo()} variant="plain">
              {ACTIONS.undo.label}
            </Button>
          )}
        </div>
      </div>
      <Sheets dream={dream} onClose={() => setSheet(undefined)} open={sheet} toggle={TOGGLE} />
    </Surface>
  );
}
