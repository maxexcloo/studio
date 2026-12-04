import { type ComponentType, useEffect, useState } from "react";

// Civitai and Reddit as plugin sources: the same browse → detail → import pattern for both.
import { Frame } from "@/core";
import {
  actionProps,
  Button,
  FormGroup,
  FormRow,
  Grid,
  IconButton,
  IconToggle,
  Media,
  Menu,
  SearchField,
  Segmented,
  State,
  useRoute,
} from "@/kit";
import { catalogue } from "@/media/catalogue";

import { setParams } from "./frame";
import { saveRecord } from "./store";

type Source = {
  info: (title: string, index: number) => [string, string][];
  /** Lists or bookmarks to browse, shown as a menu. */
  lists: string[];
  primary: string;
  secondary: string;
  sorts: string[];
  tabs: string[];
  title: string;
};

const SOURCES: Record<"civitai" | "reddit", Source> = {
  civitai: {
    info: (title, index) => [
      ["Creator", ["lumenlab", "grainhaus", "inkwell"][index % 3] ?? ""],
      ["Base Model", "Aurora XL"],
      ["Downloads", `${(index * 7.3 + 2).toFixed(1)} k`],
      ["Link", `civitai.com/${title.toLowerCase().replace(" ", "-")}`],
    ],
    lists: ["All", "Bookmarks"],
    primary: "Import Into Library",
    secondary: "Open on Civitai",
    sorts: ["Most Downloaded", "Highest Rated", "Newest"],
    tabs: ["Models", "Images", "Videos"],
    title: "Civitai",
  },
  reddit: {
    info: (_title, index) => [
      ["Subreddit", ["r/StableDiffusion", "r/aiArt", "r/ImaginaryLandscapes"][index % 3] ?? ""],
      ["Posted By", `u/maker${index}`],
      ["Score", String(120 + index * 37)],
    ],
    lists: ["r/StableDiffusion", "r/aiArt", "r/ImaginaryLandscapes", "Bookmarks"],
    primary: "Recreate in Imagine",
    secondary: "Import to Gallery",
    sorts: ["Hot", "New", "Top"],
    tabs: [],
    title: "Reddit",
  },
};

/** The section for one source. Its open item lives in the URL as `?<source>=<item id>`. */
export function browseSource(id: "civitai" | "reddit"): ComponentType {
  return function BrowseSource() {
    return <Browse id={id} source={SOURCES[id]} />;
  };
}

function Browse({ id, source }: { id: string; source: Source }) {
  const { params } = useRoute();
  const [tab, setTab] = useState(source.tabs[0]);
  const [list, setList] = useState(source.lists[0] ?? "");
  const [sort, setSort] = useState(source.sorts[0] ?? "");
  const [query, setQuery] = useState("");
  const [saved, setSaved] = useState(() => new Set<string>());
  const [bookmarks, setBookmarks] = useState(() => new Set<string>());
  // Closing the source, however its shell does it, leaves no item in the URL.
  useEffect(() => () => setParams({ [id]: undefined }), [id]);

  const needle = query.trim().toLowerCase();
  const items = catalogue
    .filter((item) => (tab === "Videos" ? item.kind === "video" : item.kind === "image"))
    .filter((item) => list !== "Bookmarks" || bookmarks.has(item.id))
    .filter((item) => item.title.toLowerCase().includes(needle));
  const open = items.findIndex((candidate) => candidate.id === params.get(id));
  const item = items[open];

  if (item) {
    const done = saved.has(item.id);
    const marked = bookmarks.has(item.id);
    return (
      <Frame
        actions={
          <IconToggle
            {...actionProps("bookmark")}
            isSelected={marked}
            onChange={() => setBookmarks((current) => toggled(current, item.id))}
          />
        }
        back={() => setParams({ [id]: undefined })}
        title={item.title}
      >
        <Media item={item} />
        <Button
          isDisabled={done}
          onPress={() => {
            setSaved((current) => toggled(current, item.id));
            if (id === "civitai")
              saveRecord("imports", {
                actions: ["Describe"],
                detail: `From Civitai · ${tab ?? ""} · ready to review`,
                fields: [
                  { label: "File", value: `${item.id}.safetensors` },
                  { label: "Source", value: "Civitai" },
                ],
                id: `civitai-${item.id}`,
                primary: "Draft Model",
                title: item.title,
              });
          }}
          variant={done ? "secondary" : "primary"}
          wide
        >
          {done ? (id === "civitai" ? "In Library › Imports" : "Sent to Imagine") : source.primary}
        </Button>
        <FormGroup title="Details">
          {source.info(item.title, open).map(([label, value]) => (
            <FormRow key={label} label={label}>
              {value}
            </FormRow>
          ))}
        </FormGroup>
        <Button variant="plain" wide>
          {source.secondary}
        </Button>
      </Frame>
    );
  }

  return (
    <Frame
      actions={
        <Menu
          actions={[
            ...source.sorts.map((each) => ({
              icon: each === sort ? ("check" as const) : undefined,
              id: `sort:${each}`,
              label: each,
            })),
            ...source.lists.map((each, index) => ({
              icon: each === list ? ("check" as const) : undefined,
              id: `list:${each}`,
              label: each,
              section: index === 0,
            })),
          ]}
          onAction={(action) => {
            const [kind, value = ""] = action.split(":");
            if (kind === "sort") setSort(value);
            else setList(value);
          }}
        >
          <IconButton {...actionProps("more")} />
        </Menu>
      }
      title={source.title}
    >
      {tab && (
        <Segmented
          label="Kind"
          onChange={setTab}
          segments={source.tabs.map((each) => ({ id: each, label: each }))}
          value={tab}
        />
      )}
      <SearchField
        label={`Search ${source.title}`}
        onChange={setQuery}
        placeholder={`Search ${list} · ${sort}`}
        value={query}
      />
      {items.length === 0 ? (
        <State
          description={
            list === "Bookmarks"
              ? "Bookmark something from its detail page and it shows here."
              : "Nothing matches. Clear the search or pick another list."
          }
          kind="empty"
          title={list === "Bookmarks" ? "No Bookmarks Yet" : "No Results"}
        />
      ) : (
        <Grid
          items={items}
          label={`${source.title} ${tab ?? list}`}
          minColumnWidth={150}
          onAction={(index) => setParams({ [id]: items[index]?.id })}
        />
      )}
    </Frame>
  );
}

function toggled(set: Set<string>, id: string) {
  const next = new Set(set);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}
