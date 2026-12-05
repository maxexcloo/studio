// Legacy's tile: 16 px corners over the muted surface, a time badge top-left, ⋯ top-right and
// Like and Dislike bottom-right as glass circles that fade in on hover. Touch screens show only a
// chosen rating and keep the actions in the long-press menu. Selecting shows a check and an amber
// outline; work in progress shows its status over a wash.
import { cn } from "cn";
import { Link } from "expo-router";
import { Check, Film } from "lucide-react";
import { View } from "react-native";

import { Icon } from "./Icon";
import { MenuItems } from "./Menu";
import type { MediaTileProps, Rating } from "./types";
import { Badge } from "./web/badge";
import { Button } from "./web/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "./web/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./web/dropdown-menu";

/** Revealed by hover or keyboard focus; touch screens without hover never show it. */
const overlay =
  "opacity-0 transition-opacity duration-160 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:hidden";

function Rate({
  onRate,
  rating,
  value,
}: {
  onRate: (rating: Rating) => void;
  rating?: Rating;
  value: Rating;
}) {
  const chosen = rating === value;
  const name = value === "like" ? (chosen ? "liked" : "like") : chosen ? "disliked" : "dislike";
  return (
    <Button
      aria-label={value === "like" ? "Like" : "Dislike"}
      aria-pressed={chosen}
      className={cn(!chosen && overlay)}
      onClick={() => onRate(value)}
      size="icon-sm"
      variant="glass"
    >
      <Icon color="currentColor" name={name} size={16} />
    </Button>
  );
}

export function MediaTile({
  actions,
  badge,
  caption,
  href,
  media,
  onPress,
  onRate,
  rating,
  selection,
  status,
  style,
  zoom,
}: MediaTileProps) {
  const image = media && (
    <img
      alt={media.title}
      className={cn(
        "absolute inset-0 size-full animate-in object-cover duration-160 fade-in-0 zoom-in-98",
        status && !status.failed && "scale-105 blur-md",
      )}
      draggable={false}
      loading="lazy"
      src={media.thumb}
    />
  );
  const body = selection ? (
    <button
      aria-label={media?.title}
      aria-pressed={selection.selected}
      className="absolute inset-0 outline-none"
      onClick={selection.onToggle}
      type="button"
    >
      {image}
    </button>
  ) : onPress ? (
    <button
      aria-label={media?.title}
      className="absolute inset-0 outline-none"
      onClick={onPress}
      type="button"
    >
      {image}
    </button>
  ) : href && !status ? (
    <ContextMenu>
      <ContextMenuTrigger className="absolute inset-0" data-zoom={zoom}>
        <Link
          aria-label={media?.title}
          className="absolute inset-0 outline-none"
          href={href}
          // RN Web's Link needs a style to render a plain block.
          style={{ position: "absolute", inset: 0 }}
        >
          {image}
        </Link>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-55">
        <MenuItems actions={actions} Item={ContextMenuItem} Separator={ContextMenuSeparator} />
      </ContextMenuContent>
    </ContextMenu>
  ) : (
    image
  );

  return (
    <View style={style}>
      <div
        className={cn(
          "group absolute inset-0 isolate overflow-hidden rounded-xl bg-muted outline-offset-2 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring",
          selection?.selected && "outline-2 outline-primary",
        )}
        style={{ backgroundColor: media?.tint }}
      >
        {body}
        {selection?.selected && (
          <div className="pointer-events-none absolute inset-0 bg-primary/10" />
        )}
        {status && (
          <div
            className={cn(
              "absolute inset-0 flex flex-col items-center justify-center gap-2 p-3 text-center text-sm",
              status.failed
                ? "bg-destructive-tint/70 text-destructive"
                : "bg-muted/70 text-muted-foreground",
            )}
          >
            <span className="font-medium">{status.label}</span>
            {status.onRetry && (
              <Button onClick={status.onRetry} size="sm" variant="outline">
                Retry
              </Button>
            )}
            {status.progress !== undefined && !status.failed && (
              <div className="absolute inset-x-0 bottom-0 h-1 bg-black/10">
                <div
                  className="h-full bg-primary transition-[width] duration-300"
                  style={{ width: `${Math.round(status.progress * 100)}%` }}
                />
              </div>
            )}
          </div>
        )}
        {!status && badge && (
          <Badge className="pointer-events-none absolute top-2 left-2" variant="media">
            {badge}
          </Badge>
        )}
        {!status && caption && (
          <p className="pointer-events-none absolute inset-x-0 bottom-0 truncate bg-linear-to-t from-black/72 px-2 pt-5 pb-1.5 text-xs text-white">
            {caption}
          </p>
        )}
        {!status && !caption && media?.kind === "video" && (
          <Badge className="pointer-events-none absolute bottom-2 left-2 gap-1" variant="media">
            <Film className="size-3" />
            {media.duration}
          </Badge>
        )}
        {selection ? (
          <span
            className={cn(
              "pointer-events-none absolute top-2 right-2 grid size-6 place-items-center rounded-full ring-2 ring-white/90",
              selection.selected ? "bg-primary text-black" : "bg-black/30",
            )}
          >
            {selection.selected && <Check className="size-4" strokeWidth={2.5} />}
          </span>
        ) : (
          !status &&
          actions.length > 0 && (
            <>
              <div className={cn("absolute top-2 right-2", overlay)}>
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={<Button aria-label="More" size="icon-sm" variant="glass" />}
                  >
                    <Icon color="currentColor" name="more" size={16} />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-55">
                    <MenuItems
                      actions={actions}
                      Item={DropdownMenuItem}
                      Separator={DropdownMenuSeparator}
                    />
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
              {onRate && (
                <div className="absolute right-2 bottom-2 flex gap-1">
                  <Rate onRate={onRate} rating={rating} value="like" />
                  <Rate onRate={onRate} rating={rating} value="dislike" />
                </div>
              )}
            </>
          )
        )}
      </div>
    </View>
  );
}
