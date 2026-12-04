import {
  ActionIcon,
  Box,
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

import type { GallerySort } from "../../../../shared/gallery-sort";
import type { MediaKind } from "../../../../shared/media";
import { AppearanceMenu, useAppearance } from "../../ui/Appearance";
import { icons } from "../../ui/icons";
import { scrollToTop } from "../../ui/scrollTop";
import { StudioLogo } from "../../ui/StudioLogo";
import { usePhone } from "../../ui/usePhone";
import { useAccount, useGroupFeature } from "../auth/AccountGate";
import { useRemembered } from "../auth/useRemembered";
import { dreamCountQuery, dreamQuery } from "../dream/queries";
import { prefetchGalleryHome } from "../gallery/queries";
import {
  type GalleryState,
  galleryKind,
  galleryRouteView,
  galleryViewPath,
  isCollectionView,
} from "../gallery/viewerLink";
import { FinishedAway } from "./FinishedAway";
import { HeaderOptions } from "./HeaderOptions";
import { redesign } from "./redesign";
import { StatusAction } from "./ServiceStatus";

import classes from "./AppHeader.module.css";

const modes = redesign
  ? [
      { to: "/images", label: "Gallery", icon: icons.image },
      { to: "/dream", label: "Dream", icon: icons.dream },
    ]
  : [
      { to: "/dream", label: "Dream", icon: icons.dream },
      { to: "/images", label: "Images", icon: icons.image },
      { to: "/videos", label: "Videos", icon: icons.video },
    ];
function ModeSwitcher({ mode }: { mode: string }) {
  const phone = usePhone();
  const location = useLocation();
  const { chat, collection, collectionFilters, turn, show, set } =
    (location.state as GalleryState | null) || {};
  const linkedGallery =
    galleryKind(location.pathname) && (chat || set)
      ? { chat, collection, collectionFilters, turn, show, set }
      : undefined;
  const view = galleryRouteView(location.pathname);
  const comparing = mode.startsWith("/compare/");
  const browsingCollections = isCollectionView(view);
  const [sort] = useRemembered<GallerySort>("gallery-sort", "newest");
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const [selected, setSelected] = useState<HTMLElement | null>(null);
  const shown = { "/dream": useGroupFeature("dream") };
  const chatUrl = useAccount().data?.chatUrl;
  // Dream's results waiting for a verdict, counted on its tab.
  const unseen =
    useQuery({
      ...dreamCountQuery,
      enabled: shown["/dream"] !== false,
      select: (count) => count.unseen,
    }).data || 0;
  const unseenId = useId();
  const client = useQueryClient();
  // The destination starts loading as the pointer or focus reaches its tab.
  const prefetch = (kind?: MediaKind) =>
    kind
      ? prefetchGalleryHome(client, kind, sort, linkedGallery)
      : void client.prefetchQuery(dreamQuery);
  const chatLink = chatUrl && (
    <Tooltip label="Chat" disabled={!phone || redesign}>
      <Box component="span" display="inline-flex">
        <Button
          component={Link}
          to="/chat"
          aria-label="Chat"
          variant="subtle"
          color="gray"
          className={classes.mode}
          px={phone ? 8 : 12}
          size="sm"
          radius="xl"
        >
          {phone && !redesign ? <icons.chat size={20} /> : "Chat"}
        </Button>
      </Box>
    </Tooltip>
  );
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
      {!redesign && chatLink}
      {modes
        .filter((item) => shown[item.to as keyof typeof shown] !== false)
        .map((item) => {
          const kind = galleryKind(item.to);
          const active =
            mode.startsWith(item.to) ||
            (comparing && kind === "image") ||
            (redesign && kind === "image" && Boolean(galleryKind(mode)));
          const count = item.to === "/dream" ? unseen : 0;
          const warm = active || browsingCollections ? undefined : () => prefetch(kind);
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
                {count > 0 && <VisuallyHidden id={unseenId}>{count} Unseen</VisuallyHidden>}
                <Button
                  aria-describedby={count ? unseenId : undefined}
                  component={Link}
                  to={kind && browsingCollections ? galleryViewPath(kind, view) : item.to}
                  replace={!!kind && ((!!collection && !active) || (browsingCollections && active))}
                  state={kind ? { ...linkedGallery, home: !active && !collection } : undefined}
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
                  {phone && !redesign ? <item.icon size={20} /> : item.label}
                </Button>
              </Indicator>
            </Tooltip>
          );
        })}
      {redesign && chatLink}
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
      data-redesign-header={redesign || undefined}
      mx="auto"
      maw={appearance.layout === "fixed" ? "var(--studio-workspace-width)" : undefined}
      onClick={(event) => {
        const target = event.target as Element;
        // Clicks in the header's popups bubble here through their portals.
        if (phone && event.currentTarget.contains(target) && !target.closest("a, button")) toTop();
      }}
    >
      <FinishedAway />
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
        {redesign ? <ModeSwitcher mode={mode} /> : <StatusAction />}
      </Group>
      {!redesign && <ModeSwitcher mode={mode} />}
      <Group gap={phone ? 0 : "xs"} wrap="nowrap" className={classes.end}>
        {redesign && <StatusAction />}
        <AppearanceMenu />
        {/* Phones keep Library in the ⋯ menu. */}
        {!phone && !redesign && (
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
        )}
        <HeaderOptions />
      </Group>
    </Group>
  );
}
