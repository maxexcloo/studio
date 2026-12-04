import { useRef, useState } from "react";

import {
  ACTIONS,
  actionProps,
  Button,
  IconButton,
  IconToggle,
  Media,
  menuAction,
  RadialMenu,
  SwipeCard,
  type SwipeCardHandle,
  Viewer,
} from "@/kit";

import type { Card, Outcome, Rating } from "./cards";

import styles from "./CardView.module.css";

const DOUBLE_TAP_MS = 280;
/** The long-press ring for the focused variant, clockwise from the top. */
const ITEM_MENU = [menuAction("love"), menuAction("keep"), menuAction("open"), menuAction("pass")];

type CardViewProps = {
  /** Plays video and loads full resolution on the front card only. */
  active: boolean;
  card: Card;
  onVerdict: (outcome: Outcome) => void;
  /**
   * For a space showing one card at a time: the card is thrown up to keep or down to pass. A
   * single is kept or passed; a pair keeps the focused variant or neither; a set rates the
   * focused member and moves on. Tapping a variant focuses it; the buttons do the same.
   */
  swipeable?: boolean;
};

/**
 * One Dream card's media. Tap a variant to open it (or focus it on a swipeable pair or set),
 * double-tap to love it and long-press for its actions. A pair compares two models on the same
 * idea; a set asks for a rating on any member, then Next.
 */
export function CardView({ active, card, onVerdict, swipeable = false }: CardViewProps) {
  const [ratings, setRatings] = useState<Record<string, Rating>>({});
  const [open, setOpen] = useState<number>();
  const [focus, setFocus] = useState(0);
  const swipe = useRef<SwipeCardHandle>(null);
  const tap = useRef({ index: -1, time: 0, timer: 0 });
  const focusing = swipeable && card.kind !== "single";
  const focused = card.variants[focus];
  const rated = Object.keys(ratings).length;

  const love = (index: number) => {
    const variant = card.variants[index];
    if (variant) onVerdict({ loved: variant, type: "love" });
  };

  // Keeps or passes a variant: a single is judged, a pair keeps it or neither, and a set rates
  // it (on a swipeable card, moving to the next unrated member and sending the set once all are).
  const decide = (index: number, rating: Rating) => {
    const variant = card.variants[index];
    if (!variant) return;
    if (card.kind === "single") return onVerdict({ type: rating });
    if (card.kind === "pair") {
      return onVerdict(
        rating === "keep" ? { type: "winner", winner: variant } : { type: "neither" },
      );
    }
    const next = { ...ratings, [variant.item.id]: rating };
    setRatings(next);
    if (!swipeable) return;
    const unrated = card.variants.findIndex((candidate) => !next[candidate.item.id]);
    if (unrated === -1) onVerdict({ ratings: next, type: "rated" });
    else setFocus(unrated);
  };
  const judge = (rating: Rating) =>
    swipeable ? swipe.current?.swipe(rating) : decide(focus, rating);
  const rate = (id: string, rating: Rating) => {
    const { [id]: current, ...rest } = ratings;
    setRatings(current === rating ? rest : { ...rest, [id]: rating });
  };

  // A second tap on the same variant loves it; a single tap focuses at once or opens once it
  // is clear no second tap follows.
  const pressed = (index: number) => {
    const now = performance.now();
    window.clearTimeout(tap.current.timer);
    if (tap.current.index === index && now - tap.current.time < DOUBLE_TAP_MS) {
      tap.current = { index: -1, time: 0, timer: 0 };
      return love(index);
    }
    if (focusing) setFocus(index);
    const timer = focusing ? 0 : window.setTimeout(() => setOpen(index), DOUBLE_TAP_MS);
    tap.current = { index, time: now, timer };
  };
  const act = (id: string) => {
    if (id === "open") setOpen(focus);
    else if (id === "love") love(focus);
    else judge(id as Rating);
  };

  const tiles = card.variants.map((variant, index) => {
    const rating = ratings[variant.item.id];
    return (
      <div
        className={styles.tile}
        data-focused={(focusing && index === focus) || undefined}
        data-rating={rating}
        key={variant.item.id}
      >
        <span className={styles.frame}>
          <Media active={active} fit="contain" item={variant.item} quality="full" />
          <button
            aria-label={focusing ? variant.model : `${ACTIONS.open.label} ${variant.model}`}
            aria-pressed={focusing ? index === focus : undefined}
            className={styles.press}
            onClick={() => pressed(index)}
            onFocus={() => setFocus(index)}
            onPointerDown={() => setFocus(index)}
            type="button"
          />
          <span className={styles.model}>{variant.model}</span>
          {focusing && (
            <span className={styles.corner}>
              <IconButton
                icon={ACTIONS.open.icon}
                label={`${ACTIONS.open.label} ${variant.model}`}
                onPress={() => setOpen(index)}
                tone="media"
              />
            </span>
          )}
          {!swipeable && card.kind === "pair" && (
            <span className={styles.corner}>
              <IconButton
                icon={ACTIONS.keep.icon}
                label={`${ACTIONS.keep.label} ${variant.model}`}
                onPress={() => decide(index, "keep")}
                tone="media"
              />
            </span>
          )}
          {card.kind === "set" && (
            <span className={styles.rate}>
              <IconToggle
                icon={ACTIONS.pass.icon}
                isSelected={rating === "pass"}
                label={`${ACTIONS.pass.label} ${variant.model}`}
                onChange={() => rate(variant.item.id, "pass")}
                tone="media"
              />
              <IconToggle
                icon={ACTIONS.keep.icon}
                isSelected={rating === "keep"}
                label={`${ACTIONS.keep.label} ${variant.model}`}
                onChange={() => rate(variant.item.id, "keep")}
                tone="media"
              />
            </span>
          )}
        </span>
      </div>
    );
  });
  const variants = (
    <div className={styles.variants} data-count={card.variants.length}>
      {tiles}
    </div>
  );

  return (
    <div className={styles.card} data-swipeable={swipeable || undefined}>
      <header className={styles.caption}>
        <strong>{card.reason}</strong>
        <span>{card.idea}</span>
      </header>
      <div className={styles.media}>
        <RadialMenu actions={ITEM_MENU} label={focused?.model ?? card.idea} onAction={act}>
          {swipeable ? (
            <SwipeCard
              axis="y"
              keyboard
              label={`${card.reason}: ${card.idea}`}
              onSwipe={(rating) => decide(focus, rating)}
              ref={swipe}
            >
              {variants}
            </SwipeCard>
          ) : (
            variants
          )}
        </RadialMenu>
      </div>
      <div className={styles.actions}>
        {card.kind === "single" && (
          <>
            <Button icon={ACTIONS.pass.icon} onPress={() => judge("pass")}>
              {ACTIONS.pass.label}
            </Button>
            <IconButton {...actionProps("love")} onPress={() => love(0)} />
            <Button icon={ACTIONS.keep.icon} onPress={() => judge("keep")} variant="primary">
              {ACTIONS.keep.label}
            </Button>
          </>
        )}
        {card.kind === "pair" && (
          <>
            <span className={styles.hint}>
              {swipeable ? "Tap one to focus it, swipe up to keep it" : "Keep the better one"}
            </span>
            <Button icon={ACTIONS.tie.icon} onPress={() => onVerdict({ type: "tie" })}>
              {ACTIONS.tie.label}
            </Button>
            <Button icon={ACTIONS.pass.icon} onPress={() => judge("pass")}>
              {ACTIONS.pass.label}
            </Button>
            {swipeable && (
              <Button icon={ACTIONS.keep.icon} onPress={() => judge("keep")} variant="primary">
                {ACTIONS.keep.label}
              </Button>
            )}
          </>
        )}
        {card.kind === "set" && (
          <>
            <span className={styles.hint}>
              {rated ? `${rated} of ${card.variants.length} rated` : "Rate any you have a view on"}
            </span>
            <Button
              icon={ACTIONS[rated ? "next" : "skip"].icon}
              onPress={() => onVerdict({ ratings, type: rated ? "rated" : "skip" })}
              variant="primary"
            >
              {ACTIONS[rated ? "next" : "skip"].label}
            </Button>
          </>
        )}
      </div>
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
