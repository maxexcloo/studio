import { Button, Icon, IconButton } from "@/kit";
import { describe } from "@/plugins/dream/cards";
import { CardView } from "@/plugins/dream/CardView";
import type { Dream } from "@/plugins/dream/engine";
import { Notice } from "@/plugins/dream/Notice";

import styles from "./GallerySpace.module.css";

type ForYouProps = { dream: Dream; onTaste: () => void };

/**
 * The For You feed: Dream's pieces in one column, newest at the end, so nothing above moves as
 * more arrive. A verdict stays on its card with its own Undo; the card never changes size.
 */
export function ForYou({ dream, onTaste }: ForYouProps) {
  const paused = dream.state === "paused";
  const headline = {
    dreaming: dream.phase,
    failed: "Couldn’t make the next piece",
    offline: "Offline; verdicts wait on this device",
    paused: "Dream is paused",
    quota: "Today’s limit reached",
  }[dream.state];
  const firstOpen = dream.stream.find((card) => !dream.verdicts[card.id]);

  return (
    <div className={styles.feed}>
      <div className={styles.header}>
        <button className={styles.phase} onClick={onTaste} type="button">
          <Icon name="dream" size="small" />
          <span>
            <strong>{headline}</strong>
            <span>
              {dream.made} of {dream.limit} today · {dream.ahead} to rate
            </span>
          </span>
        </button>
        <IconButton
          icon={paused ? "dream" : "pause"}
          label={paused ? "Resume Dream" : "Pause Dream"}
          onPress={paused ? dream.resume : dream.pause}
        />
      </div>
      {dream.stream.map((card) => {
        const outcome = dream.verdicts[card.id];
        return (
          <article
            aria-label={`${card.reason}: ${card.idea}`}
            className={styles.item}
            data-verdict={outcome?.type}
            key={card.id}
          >
            <div className={styles.body} inert={outcome ? true : undefined}>
              <CardView
                active={card === firstOpen}
                card={card}
                onVerdict={(next) => dream.verdict(card, next)}
              />
            </div>
            {outcome && (
              <div className={styles.done}>
                <Icon name="check" size="small" />
                <span>{describe(outcome)}</span>
                <Button onPress={() => dream.undo(card)} variant="plain">
                  Undo
                </Button>
              </div>
            )}
          </article>
        );
      })}
      <div className={styles.end}>
        <Notice dream={dream} variant="page" />
      </div>
    </div>
  );
}
