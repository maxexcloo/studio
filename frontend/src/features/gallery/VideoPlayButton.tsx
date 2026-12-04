import { ActionIcon, Badge, Button, Group, Tooltip } from "@mantine/core";
import type { ComponentProps } from "react";

import { icons } from "../../ui/icons";

export function VideoDurationBadge({
  duration,
  className,
}: {
  duration: string;
  className?: string;
}) {
  return duration ? (
    <Badge component="span" className={className} size="xs" color="dark" variant="filled">
      {duration}
    </Badge>
  ) : null;
}

export function VideoPlayButton({
  play,
  retry = false,
  ...swipe
}: {
  play: () => void;
  retry?: boolean;
} & Pick<
  ComponentProps<"button">,
  "onPointerDown" | "onPointerMove" | "onPointerUp" | "onPointerCancel"
>) {
  const Icon = retry ? icons.retry : icons.resume;
  return (
    <Button
      variant="default"
      radius="xl"
      pos="absolute"
      top="50%"
      left="50%"
      style={{ translate: "-50% -50%", touchAction: "none", zIndex: 1 }}
      leftSection={<Icon size={18} />}
      onClick={(event) => {
        event.stopPropagation();
        play();
      }}
      {...swipe}
    >
      {retry ? "Retry" : "Play"}
    </Button>
  );
}

/**
 * A video's play/pause and sound buttons, kept together wherever the player shows its controls.
 */
export function VideoControls({
  paused,
  onPlayPause,
  muted,
  onSound,
}: {
  paused: boolean;
  onPlayPause: () => void;
  muted: boolean;
  onSound: () => void;
}) {
  const playLabel = paused ? "Play" : "Pause";
  const soundLabel = muted ? "Unmute" : "Mute";
  const Play = paused ? icons.resume : icons.pause;
  const Sound = muted ? icons.mute : icons.sound;
  const button = { variant: "default", radius: "xl", size: "lg" } as const;
  return (
    <Group
      gap="xs"
      wrap="nowrap"
      role="group"
      aria-label="Video Controls"
      onPointerDown={(event) => event.stopPropagation()}
    >
      <Tooltip label={playLabel}>
        <ActionIcon
          {...button}
          aria-label={playLabel}
          onClick={(event) => {
            event.stopPropagation();
            onPlayPause();
          }}
        >
          <Play size={18} />
        </ActionIcon>
      </Tooltip>
      <Tooltip label={soundLabel}>
        <ActionIcon
          {...button}
          aria-label={soundLabel}
          onClick={(event) => {
            event.stopPropagation();
            onSound();
          }}
        >
          <Sound size={18} />
        </ActionIcon>
      </Tooltip>
    </Group>
  );
}
