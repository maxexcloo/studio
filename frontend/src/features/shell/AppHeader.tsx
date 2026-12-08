import {
  ActionIcon,
  Button,
  FloatingIndicator,
  Group,
  Indicator,
  Tooltip,
  VisuallyHidden,
} from "@mantine/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Link, useLocation } from "react-router";
import { dreamQueries, queries } from "studio-web";

import { useAppearance } from "../../ui/Appearance";
import { AppearanceMenu } from "../../ui/AppearanceMenu";
import { icons } from "../../ui/icons";
import { plural } from "../../ui/plural";
import { scrollToTop } from "../../ui/scrollTop";
import { StudioLogo } from "../../ui/StudioLogo";
import { usePhone } from "../../ui/usePhone";
import { usePlugin } from "../auth/AccountGate";
import { type Transient, homeFilter } from "../gallery/galleryState";
import { useGallerySort } from "../gallery/useGalleryChoice";
import { galleryKind, galleryRouteView, galleryViewPath } from "../gallery/viewerLink";
import { HeaderOptions } from "./HeaderOptions";
import { StatusAction } from "./ServiceStatus";

import classes from "./AppHeader.module.css";

const modes = [
  { to: "/chat", label: "Chat", icon: icons.chat },
  { to: "/dream", label: "Dream", icon: icons.dream },
  { to: "/images", label: "Images", icon: icons.image },
  { to: "/videos", label: "Videos", icon: icons.video },
];
const none = { comparisons: 0, ready: 0 };
function ModeSwitcher({ mode }: { mode: string }) {
  const phone = usePhone();
  const location = useLocation();
  // A set shown alone stays shown as the other output.
  const { set } = (location.state as Transient | null) || {};
  const linkedGallery = galleryKind(location.pathname) && set ? { set } : undefined;
  const view = galleryRouteView(location.pathname);
  const comparing = mode.startsWith("/compare/");
  const browsingRuns = view === "runs";
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const [selected, setSelected] = useState<HTMLElement | null>(null);
  const chat = usePlugin("chat");
  const dream = usePlugin("dream");
  // Dream's feed results waiting for a verdict, counted on its tab, and its comparisons, counted on
  // Images, which holds Comparisons; Dream's card events keep them current.
  const { data: { image, video } = { image: none, video: none } } = useQuery({
    ...dreamQueries.count(),
    enabled: dream,
  });
  const countId = useId();
  const client = useQueryClient();
  const [sort] = useGallerySort();
  // A mode starts loading as the pointer or focus reaches its tab: Dream's deck, or the gallery
  // as the tab opens it.
  const prefetch = (kind?: "image" | "video") =>
    void (kind
      ? client.prefetchInfiniteQuery(queries.media(homeFilter(kind, sort, linkedGallery ?? {})))
      : client.prefetchQuery(dreamQueries.state()));
  return (
    <Group
      ref={setRoot}
      gap={phone ? 0 : 2}
      component="nav"
      aria-label="Creative Modes"
      className={classes.modes}
      wrap="nowrap"
    >
      <FloatingIndicator target={selected} parent={root} className={classes.indicator} />
      {modes
        .filter((item) => (item.to !== "/dream" || dream) && (item.to !== "/chat" || chat))
        .map((item) => {
          const kind = galleryKind(item.to);
          const active = mode.startsWith(item.to) || (comparing && kind === "image");
          const count =
            item.to === "/dream"
              ? image.ready + video.ready
              : kind === "image"
                ? image.comparisons + video.comparisons
                : 0;
          const countLabel =
            item.to === "/dream" ? `${count} Unseen` : `${plural(count, "Comparison")} Waiting`;
          // The Sets view lists sets, not the gallery's media.
          const warm = active || (kind && browsingRuns) ? undefined : () => prefetch(kind);
          return (
            <Tooltip key={item.to} label={item.label} disabled={!phone}>
              <Indicator
                // The indicator tracks this wrapper: the Link inside merges refs anew each render,
                // so a ref there detaches and reattaches on every render and never settles.
                ref={active ? setSelected : undefined}
                component="span"
                display="inline-flex"
                disabled={!count}
                label={<span aria-hidden>{count > 99 ? "99+" : count}</span>}
                classNames={{ indicator: classes.count }}
                size={16}
                offset={4}
                zIndex={2}
              >
                {count > 0 && (
                  <VisuallyHidden id={`${countId}${item.to}`}>{countLabel}</VisuallyHidden>
                )}
                <Button
                  aria-describedby={count ? `${countId}${item.to}` : undefined}
                  component={Link}
                  to={kind && browsingRuns ? galleryViewPath(kind, "runs") : item.to}
                  replace={Boolean(kind && browsingRuns && active)}
                  state={kind ? { ...linkedGallery, home: !active } : undefined}
                  aria-label={item.label}
                  aria-current={active ? "page" : undefined}
                  onPointerEnter={warm}
                  onFocus={warm}
                  variant="subtle"
                  color={active ? undefined : "gray"}
                  className={classes.mode}
                  // Phones size it to the 44 px touch target; wider screens pad its label.
                  px={phone ? 8 : 12}
                  size="sm"
                  radius="xl"
                >
                  {phone ? (
                    <>
                      <item.icon size={20} className={active ? classes.icon : undefined} />
                      {active && <span className={classes.name}>{item.label}</span>}
                    </>
                  ) : (
                    item.label
                  )}
                </Button>
              </Indicator>
            </Tooltip>
          );
        })}
    </Group>
  );
}
function toTop() {
  const smooth =
    getComputedStyle(document.documentElement).getPropertyValue("--studio-scroll-behavior") ===
      "smooth" && !matchMedia("(prefers-reduced-motion: reduce)").matches;
  window.scrollTo({ top: 0, behavior: smooth ? "smooth" : "instant" });
  scrollToTop(document.documentElement, smooth);
}
/** `mode` is the creative-mode path, which stays behind Library and Settings. */
export function AppHeader({ mode }: { mode: string }) {
  const { appearance } = useAppearance();
  const phone = usePhone();
  const location = useLocation();
  return (
    <Group
      h="100%"
      gap="xs"
      justify="space-between"
      wrap="nowrap"
      w="100%"
      className={`${classes.bar} ${classes.header}`}
      mx="auto"
      maw={appearance.layout === "fixed" ? "var(--studio-workspace-width)" : undefined}
      onClick={(event) => {
        const target = event.target as Element;
        // Clicks in the header's popups bubble here through their portals.
        if (phone && event.currentTarget.contains(target) && !target.closest("a, button")) toTop();
      }}
    >
      <Group gap={phone ? 4 : "sm"} wrap="nowrap">
        <Link
          to="/images"
          replace={mode === "/images"}
          className={classes.home}
          onClick={(event) => {
            // Already on the gallery: the logo returns to its top rather than navigating.
            if (location.pathname !== "/images") return;
            event.preventDefault();
            toTop();
          }}
        >
          <StudioLogo order={2} />
        </Link>
        <StatusAction />
      </Group>
      <ModeSwitcher mode={mode} />
      <Group gap={phone ? 0 : "xs"} wrap="nowrap" className={classes.end}>
        {/* Phones open Appearance from the ⋯ menu. */}
        {!phone && <AppearanceMenu />}
        <Tooltip label="Library">
          <ActionIcon
            component={Link}
            to="/library"
            state={{ backgroundLocation: location }}
            aria-label="Library"
            variant="subtle"
            color="gray"
          >
            <icons.library size={19} />
          </ActionIcon>
        </Tooltip>
        <HeaderOptions />
      </Group>
    </Group>
  );
}
