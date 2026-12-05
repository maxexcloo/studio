// Legacy's header: a 68 px glass bar with the wordmark and Chats at the start, the four main spaces
// in a centred pill and Library and Settings at the end. The four spaces sit in one Embla pager that
// touch can swipe; on phones the pill shows icons. Chats, Library and Settings are pushed pages.
// The bar turns dark over Dream's always-dark stage.
import { cn } from "cn";
import useEmblaCarousel from "embla-carousel-react";
import { router } from "expo-router";
import { useTabsWithTriggers } from "expo-router/ui";
import { useEffect } from "react";

import { Icon } from "./Icon";
import { Menu } from "./Menu";
import { Segmented } from "./Segmented";
import type { Space, SpacesProps } from "./types";
import { useSpaces } from "./useSpaces";
import { usePhone } from "./useWide";
import { Button } from "./web/button";
import { badgeLabel, SpaceBadge, toneText } from "./web/space-badge";

function PageButton({ space }: { space: Space }) {
  return (
    <Button
      aria-label={badgeLabel(space.title, space.badge)}
      className={cn("relative", space.tone && toneText[space.tone])}
      onClick={() => router.push(`/${space.name}`)}
      size="icon"
      title={space.title}
      variant="ghost"
    >
      <Icon color="currentColor" name={space.icon} size={18} />
      <SpaceBadge badge={space.badge} />
    </Button>
  );
}

/** On phones the header has room for one page button each side of the pill; the rest share a ⋯. */
function PhonePages({ pages }: { pages: Space[] }) {
  const badged = pages.find((space) => space.badge !== undefined);
  return (
    <div className="relative">
      <Menu
        actions={pages.map((space) => ({
          icon: space.icon,
          key: space.name,
          onPress: () => router.push(`/${space.name}`),
          title: space.title,
          ...(space.tone ? { tone: space.tone } : {}),
        }))}
        icon="more"
        iconOnly
        label="More"
        variant="icon"
      />
      {badged && <SpaceBadge badge="dot" />}
    </div>
  );
}

export function Wordmark({ onPress }: { onPress: () => void }) {
  return (
    <button
      aria-label="Studio"
      className="shrink-0 rounded-md text-lg leading-none font-semibold tracking-[-0.055em] outline-none focus-visible:ring-2 focus-visible:ring-ring sm:text-[30px]"
      onClick={onPress}
      type="button"
    >
      Studio<span className="text-primary">.</span>
    </button>
  );
}

export function Spaces({ spaces: all }: SpacesProps) {
  const phone = usePhone();
  const { lead, main: spaces, trail } = useSpaces(all);
  const { descriptors, NavigationContent, state } = useTabsWithTriggers({
    triggers: spaces.map((space) => ({
      href: `/${space.name}`,
      name: space.name,
      type: "internal",
    })),
  });
  const focused = state.routes[state.index]?.name;
  const index = Math.max(
    0,
    spaces.findIndex((space) => space.name === focused),
  );
  const [viewport, embla] = useEmblaCarousel({
    duration: 22,
    startIndex: index,
    watchDrag: (_, event) => (event as PointerEvent).pointerType === "touch",
  });
  useEffect(() => {
    if (!embla) return;
    if (embla.selectedScrollSnap() !== index) embla.scrollTo(index);
    // A pushed page hides the pager, which Embla re-measures at zero width and resets to the first
    // slide; once it is shown again, jump back to the selected space.
    const restore = () => {
      if (embla.selectedScrollSnap() !== index) embla.scrollTo(index, true);
    };
    embla.on("reInit", restore);
    return () => void embla.off("reInit", restore);
  }, [embla, index]);
  useEffect(() => {
    const select = () => {
      const space = spaces[embla?.selectedScrollSnap() ?? 0];
      if (space && space.name !== focused) router.navigate(`/${space.name}`);
    };
    embla?.on("select", select);
    return () => void embla?.off("select", select);
  }, [embla, focused, spaces]);

  // Spaces mount on first visit, so a slide may be empty until it is swiped to.
  const screen = (name: string) => {
    const route = state.routes.find((each) => each.name === name);
    return route && descriptors[route.key]?.render();
  };

  return (
    <NavigationContent>
      <div className="flex h-full w-full flex-col">
        <header
          className={cn(
            focused === "dream" && "dark text-foreground",
            "glass relative z-30 grid h-[calc(68px+env(safe-area-inset-top))] shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-1 px-2 pt-[env(safe-area-inset-top)] sm:gap-2 sm:px-5",
            focused !== "gallery" && "border-b",
          )}
        >
          <div className="flex min-w-0 items-center gap-1 sm:gap-3">
            <Wordmark onPress={() => router.navigate("/create")} />
            {(phone ? lead.slice(0, 1) : lead).map((space) => (
              <PageButton key={space.name} space={space} />
            ))}
          </div>
          <Segmented
            compact={phone}
            label="Spaces"
            onChange={(name) => router.navigate(`/${name}`)}
            options={spaces.map((space) => ({
              badge: space.badge,
              icon: space.icon,
              label: space.title,
              tone: space.tone,
              value: space.name,
            }))}
            value={focused ?? null}
          />
          <div className="flex min-w-0 items-center justify-end gap-1">
            {phone ? (
              <PhonePages pages={[...lead.slice(1), ...trail]} />
            ) : (
              trail.map((space) => <PageButton key={space.name} space={space} />)
            )}
          </div>
        </header>
        <div ref={viewport} className="min-h-0 flex-1 overflow-hidden">
          <div className="flex h-full touch-pan-y">
            {spaces.map((space) => (
              <div
                key={space.name}
                aria-hidden={space.name !== focused}
                className="flex h-full min-w-0 flex-[0_0_100%] flex-col"
                inert={space.name !== focused}
              >
                {screen(space.name)}
              </div>
            ))}
          </div>
        </div>
      </div>
    </NavigationContent>
  );
}
