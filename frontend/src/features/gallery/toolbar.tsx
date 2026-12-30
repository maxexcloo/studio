import { SquareCheck, Upload } from "lucide";
import { lazy, Loading, Show, untrack } from "solid-js";

import {
  choices,
  choose,
  galleryPage,
  type Kind,
  narrowedWithEntry,
  sortsWhere,
} from "../../app/gallery/gallery-state";
import { selecting, setSelecting } from "../../app/gallery/selected";
import { TABS } from "../../app/pages/pages";
import { desktop } from "../../lib/screen/viewport";
import { usePageCounts } from "../../queries/media/media";
import { Toolbar as ToolbarShell } from "../../ui/bars/toolbar";
import { Zoom } from "../../ui/bars/zoom";
import { Button } from "../../ui/buttons/button";
import { FilterPopup } from "../../ui/filters/filter-popup";
import { LoadingState } from "../../ui/marks/empty";
import { Icon } from "../../ui/marks/icon";
import { SortMenu } from "../../ui/menus/sort-menu";
import { clearFilters, filtersChanged } from "./filters/defaults";
import { FilterChips } from "./filters/filter-chips";
import { FilterBody } from "./filters/filter-preload";
import { activeCount } from "./filters/filters";
import { useTypedSearch } from "./filters/typed-search";
import { ImportMenu } from "./import";
import { columnsOf, setColumns } from "./layout/columns";
import { DeckUndo, reviewUndo } from "./review/deck-undo";
import { useSaveViewAs } from "./views/save-view";
import { DisplayMenu, ViewMenu } from "./views/view-menu";

const ReviewMoreMenu = lazy(() =>
  import("./review/review-more").then((m) => ({ default: m.ReviewMoreMenu })),
);
/** The gallery's toolbar: the View menu, the shared controls and, on desktop, the active filters. */
export function Toolbar(props: {
  kind: Kind;
  count?: number;
  /** Takes what opens Search: the field on a wide screen, else the phone's search row. */
  search: (open: () => void) => void;
}) {
  const c = () => choices(props.kind);
  const pages = usePageCounts(() => props.kind);
  const saveAs = useSaveViewAs(() => props.kind);
  const [text, type] = useTypedSearch(() => props.kind);
  // An empty gallery has nothing to search, sort or select.
  const empty = () => props.count === 0 && !c().q && !activeCount(c());

  return (
    <ToolbarShell
      placed
      noun={TABS[galleryPage(props.kind)].label}
      q={c().view === "review" ? "" : text()}
      onQ={c().view === "review" ? undefined : type}
      searchDisabled={c().view === "review" ? undefined : empty()}
      opener={untrack(() => props.search)}
      start={
        <>
          <ViewMenu kind={props.kind} count={props.count} />
          <Show when={c().view === "review"}>
            <DeckUndo run={reviewUndo()[galleryPage(props.kind)]} />
          </Show>
        </>
      }
      after={
        <Show when={desktop() && (c().view !== "review" || narrowedWithEntry(props.kind))}>
          <FilterChips kind={props.kind} inline />
        </Show>
      }
      zoom={
        // Review shows one card and a feed one column, so there are no tiles to size.
        <Show when={desktop() && c().view !== "review" && c().layout !== "feed"}>
          <Zoom
            class="mx-2"
            columns={columnsOf(props.kind)}
            onChange={(n) => setColumns(props.kind, n)}
          />
        </Show>
      }
      sort={
        <SortMenu
          groups={sortsWhere((sort) =>
            sort === "starred"
              ? c().view !== "review"
              : sort !== "best" || (pages.isSuccess && pages.data.best),
          )}
          value={c().sort}
          onChange={(sort) => choose(props.kind, { sort })}
          disabled={empty()}
          fallback="newest"
        />
      }
      tools={
        // Review shows one card, so View gives way to Review's Mark Viewed menu.
        <Show
          when={c().view !== "review"}
          fallback={
            <Loading fallback={null}>
              <ReviewMoreMenu kind={props.kind} disabled={props.count === 0} />
            </Loading>
          }
        >
          <DisplayMenu kind={props.kind} />
        </Show>
      }
      filters={
        <FilterPopup
          // Review starts at Unrated and Unviewed, which count for nothing: only what differs does.
          active={filtersChanged(props.kind)}
          onReset={() => clearFilters(props.kind, c().q)}
          onSave={saveAs.ready() ? saveAs.ask : undefined}
          class="w-128 outline-none"
          disabled={empty()}
        >
          <Loading fallback={<LoadingState label="Loading Filters" />}>
            <FilterBody kind={props.kind} />
          </Loading>
        </FilterPopup>
      }
      imports={
        <Show when={c().view !== "review"}>
          <ImportMenu
            kind={props.kind}
            trigger={(p) => (
              <Button {...p} variant="ghost" label="Import">
                <Icon of={Upload} />
              </Button>
            )}
          />
        </Show>
      }
      select={
        // Review shows one card, so there is nothing to select.
        <Show when={c().view !== "review"}>
          <Button
            variant="ghost"
            label="Select"
            aria-pressed={selecting(props.kind) ? "true" : "false"}
            disabled={empty()}
            onClick={() => setSelecting(props.kind, !selecting(props.kind))}
          >
            <Icon of={SquareCheck} />
          </Button>
        </Show>
      }
    />
  );
}
