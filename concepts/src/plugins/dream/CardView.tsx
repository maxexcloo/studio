import { useRef, useState } from "react";

import {
  Button,
  IconButton,
  IconToggle,
  Media,
  SwipeCard,
  type SwipeCardHandle,
  Viewer,
} from "@/kit";

import type { Card, Outcome, Rating } from "./cards";

import styles from "./CardView.module.css";

const STAMPS: Record<Card["kind"], Record<Rating, string>> = {
  pair: { keep: "Pick", pass: "Neither" },
  set: { keep: "Keep", pass: "Pass" },
  single: { keep: "Keep", pass: "Pass" },
};

type CardViewProps = {
  /** Plays video and loads full resolution on the front card only. */
  active: boolean;
  card: Card;
  onVerdict: (outcome: Outcome) => void;
  /**
   * For a space showing one card at a time: the card is thrown up or down. A single is kept or
   * passed; a pair picks the focused variant or neither; a set rates the focused member and
   * moves on. Tapping a variant focuses it; the buttons do the same without a swipe.
   */
  swipeable?: boolean;
};

/**
 * One Dream card's media. A single fills the card; a pair compares two models on the same idea
 * (tap the better one, or focus and swipe); a set asks for a rating on any member, then Next.
 */
export function CardView({ active, card, onVerdict, swipeable = false }: CardViewProps) {
  const [ratings, setRatings] = useState<Record<string, Rating>>({});
  const [open, setOpen] = useState<number>();
  const [focus, setFocus] = useState(0);
  const swipe = useRef<SwipeCardHandle>(null);
  const judge = (type: "keep" | "pass") =>
    swipeable ? swipe.current?.swipe(type) : onVerdict({ type });
  const focused = card.variants[focus];

  // A throw: keep or pass a single, pick the focused variant of a pair or neither, or rate the
  // focused member of a set and move to the next unrated one (sending the set once all are).
  const thrown = (direction: Rating) => {
    if (card.kind === "single") return onVerdict({ type: direction });
    if (card.kind === "pair") {
      return onVerdict(
        direction === "keep" && focused ? { type: "winner", winner: focused } : { type: "neither" },
      );
    }
    if (!focused) return;
    const next = { ...ratings, [focused.item.id]: direction };
    setRatings(next);
    const unrated = card.variants.findIndex((variant) => !next[variant.item.id]);
    if (unrated === -1) onVerdict({ ratings: next, type: "rated" });
    else setFocus(unrated);
  };
  const rate = (id: string, rating: Rating) => {
    const { [id]: current, ...rest } = ratings;
    setRatings(current === rating ? rest : { ...rest, [id]: rating });
  };
  const rated = Object.keys(ratings).length;

  const tiles = card.variants.map((variant, index) => {
    const rating = ratings[variant.item.id];
    return (
      <div
        className={styles.tile}
        data-focused={(swipeable && card.kind !== "single" && index === focus) || undefined}
        data-rating={rating}
        key={variant.item.id}
      >
        <span className={styles.frame}>
          <Media active={active} fit="contain" item={variant.item} quality="full" />
          {card.kind !== "single" && (swipeable || card.kind === "pair") && (
            <button
              aria-label={swipeable ? `Focus ${variant.model}` : `Pick ${variant.model}`}
              aria-pressed={swipeable ? index === focus : undefined}
              className={styles.press}
              onClick={() =>
                swipeable ? setFocus(index) : onVerdict({ type: "winner", winner: variant })
              }
              type="button"
            />
          )}
          {card.kind !== "single" && <span className={styles.model}>{variant.model}</span>}
          {card.kind === "pair" && (
            <span className={styles.corner}>
              <IconButton icon="expand" label="Open" onPress={() => setOpen(index)} tone="media" />
            </span>
          )}
          {card.kind === "set" && (
            <span className={styles.rate}>
              <IconToggle
                icon="close"
                isSelected={rating === "pass"}
                label={`Pass ${variant.model}`}
                onChange={() => rate(variant.item.id, "pass")}
                tone="media"
              />
              <IconToggle
                icon="heart"
                isSelected={rating === "keep"}
                label={`Keep ${variant.model}`}
                onChange={() => rate(variant.item.id, "keep")}
                tone="media"
              />
            </span>
          )}
        </span>
      </div>
    );
  });

  return (
    <div className={styles.card} data-kind={card.kind}>
      <header className={styles.caption}>
        <strong>{card.reason}</strong>
        <span>{card.idea}</span>
      </header>
      {swipeable ? (
        <div className={styles.deck}>
          <SwipeCard
            axis="y"
            keyboard
            label={`${card.reason}: ${card.idea}`}
            onSwipe={thrown}
            ref={swipe}
            stamps={STAMPS[card.kind]}
          >
            <div className={styles.variants} data-count={card.variants.length}>
              {tiles}
            </div>
          </SwipeCard>
        </div>
      ) : (
        <div className={styles.variants} data-count={card.variants.length}>
          {tiles}
        </div>
      )}
      {card.kind === "single" && (
        <div className={styles.actions}>
          <span className={styles.hint}>{card.variants[0]?.model}</span>
          <Button icon="close" onPress={() => judge("pass")}>
            Pass
          </Button>
          <IconButton
            icon="sparkle"
            label="Love: More Like This"
            onPress={() => onVerdict({ type: "love" })}
          />
          <Button icon="heart" onPress={() => judge("keep")} variant="primary">
            Keep
          </Button>
        </div>
      )}
      {card.kind === "pair" && (
        <div className={styles.actions}>
          <span className={styles.hint}>
            {swipeable ? "Focus one, swipe up to pick it" : "Tap the better one"}
          </span>
          <Button onPress={() => onVerdict({ type: "tie" })}>Tie</Button>
          <Button onPress={() => judge("pass")}>Neither</Button>
          {swipeable && focused && (
            <Button onPress={() => judge("keep")} variant="primary">
              {`Pick ${focused.model}`}
            </Button>
          )}
        </div>
      )}
      {card.kind === "set" && (
        <div className={styles.actions}>
          <span className={styles.hint}>
            {rated ? `${rated} of ${card.variants.length} rated` : "Rate any you have a view on"}
          </span>
          <Button
            onPress={() => onVerdict({ ratings, type: rated ? "rated" : "skip" })}
            variant="primary"
          >
            {rated ? "Next" : "Skip Set"}
          </Button>
        </div>
      )}
      <Viewer
        index={open ?? 0}
        isOpen={open !== undefined}
        items={card.variants.map((variant) => variant.item)}
        onIndexChange={setOpen}
        onOpenChange={(isOpen) => !isOpen && setOpen(undefined)}
      />
    </div>
  );
}
