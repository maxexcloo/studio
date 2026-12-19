import { useLocation, useNavigate } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import { Layers, SquareCheck, type IconNode } from "lucide";
import { Show } from "solid-js";

import { scrollTop } from "../../lib/taps";
import { desktop } from "../../lib/viewport";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { SelectionBar } from "../../ui/selection-bar";
import { TABS, usePages } from "../shell/pages";
import { Wordmark } from "../shell/top-bar";
import { useBrowseItems } from "./entries";
import { browsing, setBrowsing } from "./open";
import { SourceSwitch } from "./source-switch";

/** The mark's menu while browsing: Studio's pages and Library, each leaving the browser for it, then the browsers. */
function useMarkItems() {
  const pages = usePages();
  const browse = useBrowseItems();
  const location = useLocation();
  const navigate = useNavigate();
  const leave = (path: string) => {
    setBrowsing(undefined);
    // An open chat is already on Chat's page; the page left beneath keeps its place.
    const open = path === "/chat" && location.pathname.startsWith("/chat/");
    if (location.pathname !== path && !open) navigate(path, { scroll: false });
  };
  return (): MenuItem[] => [
    ...pages().map((p, i) => ({
      label: TABS[p].label,
      icon: <Icon of={TABS[p].icon} />,
      section: i === 0 ? "Studio" : undefined,
      onSelect: () => leave(`/${p}`),
    })),
    { label: "Library", icon: <Icon of={Layers} />, onSelect: () => leave("/library") },
    ...browse().map((item) => ({ ...item, checked: item.label.toLowerCase() === browsing() })),
  ];
}

/**
 * A browser's page: Studio's mark, the search, filters and actions in the header, then the content,
 * which scrolls. Phones keep the header to one row and put the filters at the top of the content.
 */
export function Frame(props: {
  search?: JSX.Element;
  filters?: JSX.Element;
  actions?: JSX.Element;
  /** A column beside the content on desktop, scrolling on its own. */
  rail?: JSX.Element;
  /** Floats over the foot of the content, such as the selection bar. */
  foot?: JSX.Element;
  children: JSX.Element;
}) {
  const items = useMarkItems();
  let scroller: HTMLDivElement | undefined;
  // A tap on the header's empty space takes the content to the top; native, as iOS sends no
  // delegated click to a non-interactive element.
  const tapToTop = (el: HTMLElement) =>
    el.addEventListener("click", (e) => e.target === el && scrollTop(scroller));
  return (
    <>
      <header ref={tapToTop} class="flex shrink-0 items-center gap-2 px-3 py-2.5 md:px-4">
        <Wordmark items={items()} />
        <SourceSwitch />
        {props.search}
        <Show when={desktop()}>
          <div class="flex min-w-0 items-center gap-2 overflow-x-auto">{props.filters}</div>
        </Show>
        <div class="ml-auto flex shrink-0 items-center gap-2">{props.actions}</div>
      </header>
      <div class="isolate flex min-h-0 flex-1">
        <Show when={desktop() && props.rail}>
          <aside class="w-60 shrink-0 overflow-y-auto overscroll-contain px-2 pb-6">
            {props.rail}
          </aside>
        </Show>
        <div
          ref={scroller}
          data-browse-scroller
          class="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto px-(--media-inset) pb-24"
        >
          <Show when={!desktop()}>
            <div class="flex flex-wrap items-center gap-2 px-(--media-text-inset) pb-3 empty:hidden">
              {props.filters}
            </div>
          </Show>
          {props.children}
        </div>
      </div>
      {props.foot}
    </>
  );
}

/** Select, as the gallery's: it starts and ends choosing tiles. */
export function SelectButton(props: { on: boolean; onClick: () => void }) {
  return (
    <Button
      variant={props.on ? "secondary" : "ghost"}
      label="Select"
      aria-pressed={props.on}
      onClick={() => props.onClick()}
    >
      <Icon of={SquareCheck} />
    </Button>
  );
}

/** The selection bar over the foot of the page: Exit, the count, All and None, then the bulk action. */
export function Selection(props: {
  count: number;
  action: string;
  icon: IconNode;
  busy: boolean;
  onAct: () => void;
  onAll: () => void;
  onNone: () => void;
  onExit: () => void;
}) {
  return (
    <div class="pointer-events-none absolute inset-x-0 bottom-(--dock-bottom) flex justify-center px-(--dock-inset)">
      <div class="pointer-events-auto">
        <SelectionBar
          inline
          count={props.count}
          onExit={() => props.onExit()}
          select={
            desktop()
              ? [
                  { label: "All", onSelect: () => props.onAll() },
                  { label: "None", onSelect: () => props.onNone() },
                ]
              : undefined
          }
        >
          <Button
            variant="ghost"
            size="sm"
            class="shrink-0"
            disabled={!props.count || props.busy}
            onClick={() => props.onAct()}
          >
            {props.busy ? <Spinner /> : <Icon of={props.icon} />}
            {props.action}
          </Button>
        </SelectionBar>
      </div>
    </div>
  );
}
