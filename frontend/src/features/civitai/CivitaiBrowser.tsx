import { ActionIcon, Tooltip } from "@mantine/core";
import { useIsFetching, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { api } from "studio-web";
import { civitaiKeys, civitaiQueries } from "studio-web/civitai";

import { BrowserFrame } from "../../ui/BrowserFrame";
import { type BrowserView, BrowserViewMenu } from "../../ui/BrowserViewMenu";
import { icons } from "../../ui/icons";
import { ScrollingSegments } from "../../ui/ScrollingSegments";
import { usePhone } from "../../ui/usePhone";
import { ViewMenu } from "../../ui/ViewMenu";
import { useIsAdmin } from "../auth/AccountGate";
import { BrowserSelection, useBrowserSelection } from "../gallery/BrowserSelection";
import { useGalleryColumns } from "../gallery/useGalleryLayout";
import { ZoomSlider } from "../gallery/ZoomSlider";
import {
  type CivitaiPage,
  type CivitaiSearch,
  type CivitaiViewKind,
  civitaiImageSorts,
  civitaiModelSorts,
  civitaiPath,
  civitaiPeriods,
  civitaiSearch,
  civitaiViewKind,
  civitaiViews,
  isCivitaiItem,
} from "./civitai";
import { CivitaiBookmarks, CivitaiBookmarkToggle, CivitaiPageToggle } from "./CivitaiBookmarks";
import { CivitaiFilters } from "./CivitaiFilters";
import { CivitaiMediaListing, CivitaiModels, useCivitaiMedia } from "./CivitaiListings";
import { CivitaiMediaPage } from "./CivitaiMedia";
import { CivitaiModel } from "./CivitaiModel";
import { mediaQuery, modelsQuery } from "./items";
import { useCivitaiLink, useCivitaiViews } from "./useCivitaiLink";

import classes from "../gallery/Browser.module.css";

const choices = (sorts: string[]) => sorts.map((sort) => ({ value: sort, label: sort }));
/** Civitai's periods cover every sort. */
const timed = () => true;

/** Browse Civitai, over the page its `?civitai=` link opened it on. */
export function CivitaiBrowser() {
  const { page, show, close } = useCivitaiLink();
  if (!page) return null;
  return <Browser page={page} onPage={show} onClose={close} />;
}

function Browser({
  page,
  onPage,
  onClose,
}: {
  page: CivitaiPage;
  onPage: (page: CivitaiPage) => void;
  onClose: () => void;
}) {
  const admin = useIsAdmin();
  const phone = usePhone();
  const client = useQueryClient();
  const [views, setViews] = useCivitaiViews();
  const item = isCivitaiItem(page) ? page : undefined;
  // A model or a saved item returns to the listing it was opened from.
  const [listing, setListing] = useState<CivitaiSearch>(() =>
    isCivitaiItem(page)
      ? civitaiSearch("models", { ...views.models, ratings: page.ratings })
      : page,
  );
  if (!isCivitaiItem(page) && civitaiPath(page) !== civitaiPath(listing)) setListing(page);
  const search = isCivitaiItem(page) ? listing : page;
  const [trail, setTrail] = useState<CivitaiPage[]>([]);
  const [ahead, setAhead] = useState<CivitaiPage[]>([]);
  const positions = useRef(new Map<string, number>());
  const follow = (next: CivitaiPage) => {
    if (civitaiPath(next) === civitaiPath(page)) return;
    setTrail((pages) => [...pages, page]);
    setAhead([]);
    onPage(next);
  };
  const followRelated = (next: CivitaiPage) => follow({ ...next, ratings: page.ratings });
  const back = () => {
    onPage(trail.at(-1) ?? listing);
    setTrail((pages) => pages.slice(0, -1));
    setAhead((pages) => [page, ...pages]);
  };
  const forward = (next: CivitaiPage) => {
    onPage(next);
    setTrail((pages) => [...pages, page]);
    setAhead((pages) => pages.slice(1));
  };
  const zoom = useGalleryColumns("civitai");
  const [text, setText] = useState<string>();
  const local = text ?? search.prompt;
  const needle = local.trim().toLowerCase();
  const searchProvider = () => {
    const term = local.trim();
    if (!term) return;
    follow(
      search.view === "models"
        ? { ...search, ...(!search.query && views.search), query: term, prompt: "" }
        : { ...search, username: term, sort: "Newest", period: "AllTime", prompt: "" },
    );
    setText("");
  };
  const mediaPage = !item && search.view !== "models";
  const media = useCivitaiMedia(search, needle, mediaPage);
  const selection = useBrowserSelection(civitaiPath(search), media.items, ({ id }) =>
    api.request("POST /api/plugins/civitai/media/{id}/import", { params: { id: String(id) } }),
  );
  const model = useQuery({
    ...civitaiQueries.model(item?.id ?? 0),
    enabled: page.view === "model",
  }).data;
  const shown =
    page.view === "model"
      ? civitaiKeys.model(page.id)
      : page.view === "media"
        ? civitaiKeys.mediaItem(page.id)
        : search.view === "models"
          ? civitaiKeys.models(modelsQuery(search))
          : civitaiKeys.media(mediaQuery(search));
  const refreshing = useIsFetching({ queryKey: shown }) > 0;
  const change = (patch: Partial<CivitaiSearch>) => onPage({ ...search, ...patch });
  const remember = (kind: CivitaiViewKind | undefined, view: BrowserView) =>
    kind && setViews({ ...views, [kind]: view });
  // A creator's images and videos stay theirs between those two.
  const switchView = (view: CivitaiSearch["view"]) =>
    follow(
      search.view !== "models" && view !== "models"
        ? { ...search, view, ...(!search.username && views[view]) }
        : civitaiSearch(view, {
            ...views[view],
            baseModels: search.baseModels,
            ratings: search.ratings,
          }),
    );
  const where =
    !item &&
    (phone ? (
      <ViewMenu
        label="Civitai View"
        compact
        value={search.view}
        groups={[civitaiViews]}
        onChange={switchView}
      />
    ) : (
      <ScrollingSegments
        aria-label="Civitai View"
        radius="xl"
        data={[...civitaiViews]}
        value={search.view}
        onChange={(view) => switchView(view as CivitaiSearch["view"])}
      />
    ));
  const home = () => follow(civitaiSearch("models", { ...views.models, ratings: page.ratings }));
  return (
    <BrowserFrame
      title="Civitai"
      history
      onBack={trail.length || item ? back : undefined}
      onForward={ahead[0] && (() => forward(ahead[0]!))}
      onHome={item ? home : undefined}
      where={where}
      search={
        item
          ? undefined
          : {
              label: "Search Loaded Results",
              value: local,
              onChange: setText,
              provider: { label: "Search Civitai", onSearch: searchProvider },
            }
      }
      headerActions={
        <>
          {model && (
            <CivitaiBookmarkToggle target={{ kind: "model", id: model.id, name: model.name }} />
          )}
          {!item && <CivitaiPageToggle page={search} />}
          <CivitaiBookmarks current={page} onPage={follow} />
          {!item && (
            <>
              <BrowserViewMenu
                label="View"
                sorts={choices(search.view === "models" ? civitaiModelSorts : civitaiImageSorts)}
                periods={civitaiPeriods}
                timed={timed}
                value={search}
                onChange={({ sort, period }) => {
                  remember(civitaiViewKind(search), { sort, period });
                  change({ sort, period });
                }}
              />
              <CivitaiFilters search={search} onPage={onPage} />
            </>
          )}
        </>
      }
      actions={
        !item &&
        (selection.selected ? (
          <BrowserSelection label="Civitai Selection" selection={selection} items={media.items} />
        ) : (
          <>
            <ZoomSlider {...zoom} className={classes.tileZoom} />
            {mediaPage && (
              <Tooltip label="Select Items">
                <ActionIcon
                  aria-label="Select Items"
                  variant="subtle"
                  color="gray"
                  onClick={selection.start}
                >
                  <icons.select size={18} />
                </ActionIcon>
              </Tooltip>
            )}
          </>
        ))
      }
      busy={selection.importing}
      onRefresh={() => void client.refetchQueries({ queryKey: shown })}
      refreshing={refreshing}
      onClose={onClose}
    >
      {page.view === "model" ? (
        <CivitaiModel key={page.id} page={page} admin={admin} onPage={followRelated} />
      ) : page.view === "media" ? (
        <CivitaiMediaPage id={page.id} onPage={followRelated} onClose={back} />
      ) : page.view === "models" ? (
        <CivitaiModels
          page={search}
          needle={needle}
          columns={zoom.columns}
          positions={positions.current}
          onPage={follow}
        />
      ) : (
        <CivitaiMediaListing
          page={search}
          media={media}
          needle={needle}
          columns={zoom.columns}
          positions={positions.current}
          selected={selection.selected}
          importing={selection.importing}
          onToggle={selection.toggle}
          onPage={followRelated}
        />
      )}
    </BrowserFrame>
  );
}
