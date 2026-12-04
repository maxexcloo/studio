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

type CardViewProps = {
  /** Plays video and loads full resolution on the front card only. */
  active: boolean;
  card: Card;
  onVerdict: (outcome: Outcome) => void;
  /** A single throws right to keep and left to pass, for a space showing one card at a time. */
  swipeable?: boolean;
};

/**
 * One Dream card's media. A single fills the card; a pair compares two models on the same idea
 * (tap the better one); a set asks for a rating on any member, then Next.
 */
export function CardView({ active, card, onVerdict, swipeable = false }: CardViewProps) {
  const [ratings, setRatings] = useState<Record<string, Rating>>({});
  const [open, setOpen] = useState<number>();
  const swipe = useRef<SwipeCardHandle>(null);
  const thrown = swipeable && card.kind === "single";
  const judge = (type: "keep" | "pass") =>
    thrown ? swipe.current?.swipe(type) : onVerdict({ type });
  const rate = (id: string, rating: Rating) => {
    const { [id]: current, ...rest } = ratings;
    setRatings(current === rating ? rest : { ...rest, [id]: rating });
  };
  const rated = Object.keys(ratings).length;

  const tiles = card.variants.map((variant, index) => {
    const rating = ratings[variant.item.id];
    return (
      <div className={styles.tile} data-rating={rating} key={variant.item.id}>
        <span className={styles.frame}>
          <Media active={active} fit="contain" item={variant.item} quality="full" />
          {card.kind === "pair" && (
            <button
              aria-label={`Pick ${variant.model}`}
              className={styles.press}
              onClick={() => onVerdict({ type: "winner", winner: variant })}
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
      <div className={styles.variants} data-count={card.variants.length}>
        {thrown ? (
          <SwipeCard
            label={`${card.reason}: ${card.idea}`}
            onSwipe={(type) => onVerdict({ type })}
            ref={swipe}
          >
            {tiles}
          </SwipeCard>
        ) : (
          tiles
        )}
      </div>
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
          <span className={styles.hint}>Tap the better one</span>
          <Button onPress={() => onVerdict({ type: "tie" })}>Tie</Button>
          <Button onPress={() => onVerdict({ type: "neither" })}>Neither</Button>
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
