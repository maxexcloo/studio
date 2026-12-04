import { ActionIcon, Button, Group, Text, Tooltip, UnstyledButton } from "@mantine/core";
import { type ReactNode, useLayoutEffect, useRef } from "react";

import type { MediaItem } from "../../../../shared/media";
import { icons } from "../../ui/icons";
import { useSideways } from "../../ui/usePhone";
import {
  ComparisonVariant,
  ComparisonVariants,
  VariantNavigation,
} from "../compare/ComparisonVariants";
import { ViewerMetadata } from "../gallery/ViewerChrome";
import { DeckMedia } from "./DeckMedia";

import classes from "../compare/ComparePage.module.css";

export function DreamComparison({
  variants,
  active,
  phone,
  winner,
  liked,
  select,
  pick,
  like,
  onDisplayed,
  playback,
}: {
  variants: { item: MediaItem; label: string }[];
  active: number;
  phone: boolean;
  winner?: number;
  liked: number[];
  select: (index: number) => void;
  pick: (index: number) => void;
  like: (index: number) => void;
  onDisplayed: (item: MediaItem) => void;
  playback?: ReactNode;
}) {
  const sideways = useSideways();
  const track = useRef<HTMLDivElement>(null);
  const navigation = phone && (
    <VariantNavigation active={active} count={variants.length} kind="Variant" select={select} />
  );
  const indexAt = (row: HTMLDivElement) => Math.round(row.scrollLeft / (row.clientWidth || 1));
  useLayoutEffect(() => {
    const row = track.current;
    if (phone && row && indexAt(row) !== active) {
      row.scrollTo({ left: active * row.clientWidth, behavior: "instant" });
    }
  }, [active, phone]);
  return (
    <div className={classes.stage} aria-label="Dream Comparison" role="group">
      <ComparisonVariants
        scroll={phone}
        count={variants.length}
        ref={track}
        onScroll={
          phone
            ? ({ currentTarget }) => {
                const index = Math.max(0, Math.min(variants.length - 1, indexAt(currentTarget)));
                if (index !== active) select(index);
              }
            : undefined
        }
      >
        {variants.map(({ item, label }, index) => (
          <ComparisonVariant
            key={item.id}
            active={active === index}
            scroll={phone}
            caption={
              <Group gap="xs" wrap="nowrap" justify="space-between">
                {sideways && navigation}
                <div style={{ minWidth: 0 }}>
                  <Text size="sm" fw={600} truncate title={label}>
                    {label}
                  </Text>
                  <ViewerMetadata item={item} />
                </div>
                <Group gap={4} wrap="nowrap">
                  <Tooltip label={liked.includes(index) ? `Unlike ${label}` : `Like ${label}`}>
                    <ActionIcon
                      variant={liked.includes(index) ? "light" : "subtle"}
                      aria-label={`Like ${label}`}
                      aria-pressed={liked.includes(index)}
                      onClick={() => like(index)}
                    >
                      <icons.like size={18} />
                    </ActionIcon>
                  </Tooltip>
                  <Button
                    size="compact-sm"
                    variant={winner === index ? "light" : "default"}
                    aria-label={
                      winner === index ? `Clear Winner ${label}` : `Pick ${label} as Winner`
                    }
                    aria-pressed={winner === index}
                    onClick={() => pick(index)}
                  >
                    {winner === index ? "Winner" : "Pick"}
                  </Button>
                </Group>
              </Group>
            }
          >
            <UnstyledButton
              pos="relative"
              className={classes.tile}
              aria-label={`Show ${label}`}
              aria-pressed={active === index}
              onClick={() => select(index)}
            >
              <DeckMedia
                item={item}
                hostVideo
                onDisplayed={active === index ? onDisplayed : undefined}
              />
            </UnstyledButton>
          </ComparisonVariant>
        ))}
      </ComparisonVariants>
      {((phone && !sideways) || playback) && (
        <div className={classes.captionBar}>
          {!sideways && navigation}
          {playback}
        </div>
      )}
    </div>
  );
}
