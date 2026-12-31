import { Clock, Globe, Link as LinkIcon, Rss, Search, User, type IconNode } from "lucide";
import { createEffect, createSignal, createUniqueId, For, Show } from "solid-js";

import { desktop } from "../../lib/screen/viewport";
import { compact } from "../../lib/values/format";
import { SearchField as Field } from "../../ui/fields/text-field";
import { Icon } from "../../ui/marks/icon";
import { LIST_ITEM } from "../../ui/menus/menu";
import { pickerKeys } from "../../ui/pickers/grouped-picker";
import { useRedditSubreddits } from "./queries";
import type { Reddit } from "./reddit-actions";
import { go, open, searches, spot } from "./reddit-state";
import { feedPlace, memberPath, placeLabel, redditLink, SAVED, searchable } from "./redlib";

type Row = {
  key: string;
  label: string;
  icon: IconNode;
  image?: string;
  hint?: string;
  run: () => void;
};

/**
 * Reddit's one field: a search within this place or all of Reddit, a subreddit, user or feed to jump
 * to, or a pasted link. Its suggestions take the arrow keys and Enter.
 */
export function SearchField(props: {
  reddit: Reddit;
  /** Opens what was typed, a link to a post included. */
  onOpen: (text: string, everywhere: boolean) => void;
  autofocus?: boolean;
  /** Gives a phone's row back once something is opened. */
  onDone?: () => void;
}) {
  const [text, setText] = createSignal(spot().q);
  const [active, setActive] = createSignal(false);
  const [asked, setAsked] = createSignal("");
  let root: HTMLDivElement | undefined;
  // The field follows the listing, as Back or a cleared search changes it.
  createEffect(
    () => spot().q,
    (q) => void setText(q),
  );
  // Subreddits are looked up once typing rests.
  createEffect(
    () =>
      active()
        ? text()
            .trim()
            .replace(/^\/?r\//i, "")
        : "",
    (typed) => {
      const wanted = /^[\w ]{2,40}$/.test(typed) && typed !== spot().q ? typed : "";
      const timer = window.setTimeout(() => setAsked(wanted), wanted ? 250 : 0);
      return () => clearTimeout(timer);
    },
  );
  const found = useRedditSubreddits(asked);
  const close = () => {
    setActive(false);
    (document.activeElement as HTMLElement | null)?.blur();
  };
  const pick = (run: () => void) => () => {
    close();
    props.onDone?.();
    run();
  };
  const rowsFor = (typed: string): Row[] => {
    const here = spot().place;
    const link = redditLink(typed, props.reddit.redlib());
    if (!typed)
      return searches().map((q) => ({
        key: `recent ${q}`,
        label: q,
        icon: Clock,
        run: () => props.onOpen(q, false),
      }));
    const name = typed.replace(/^\/?r\//i, "").toLowerCase();
    const subs = ((asked() && found.data) || []).slice(0, 8).map((s) => ({
      key: `r/${s.name}`,
      label: `r/${s.name}`,
      icon: Rss,
      image: s.icon,
      hint: s.members ? compact(s.members) : undefined,
      run: () => {
        setText("");
        open(`/r/${s.name}`);
      },
    }));
    if (link)
      return [
        {
          key: "link",
          label: "place" in link ? placeLabel(link.place) : "Open Post",
          icon: LinkIcon,
          run: () => {
            setText("");
            props.onOpen(typed, false);
          },
        },
        // A name half typed after r/ still finds its subreddit.
        ...subs.filter((s) => s.label.toLowerCase() !== `r/${name}`),
      ];
    const jump = [
      ...props.reddit.feeds().map((f) => ({ label: f.name, place: feedPlace(f), icon: Rss })),
      ...(["subreddit", "user"] as const).flatMap((kind) =>
        props.reddit.members(kind).map((m) => ({
          label: placeLabel(memberPath(m)),
          place: memberPath(m),
          icon: kind === "user" ? User : Rss,
        })),
      ),
    ]
      .filter((p) => p.label.toLowerCase().includes(typed.toLowerCase()))
      .slice(0, 4);
    return [
      ...(searchable(here) || here === SAVED
        ? [
            {
              key: "here",
              label: typed,
              hint: placeLabel(here, props.reddit.places()),
              icon: Search,
              run: () => props.onOpen(typed, false),
            },
          ]
        : []),
      {
        key: "everywhere",
        label: typed,
        hint: "All of Reddit",
        icon: searchable(here) ? Globe : Search,
        run: () => props.onOpen(typed, true),
      },
      ...jump.map((p) => ({
        key: `jump ${p.place}`,
        label: p.label,
        icon: p.icon,
        run: () => {
          setText("");
          open(p.place);
        },
      })),
      ...subs.filter((s) => !jump.some((p) => p.label.toLowerCase() === s.label.toLowerCase())),
    ];
  };
  const rows = () => rowsFor(text().trim());
  const openList = () => active() && rows().length > 0;
  // Closed, however it was, it leaves no suggestion for the field to name.
  createEffect(openList, (open) => {
    if (!open) root?.querySelector("input")?.removeAttribute("aria-activedescendant");
  });
  const listId = createUniqueId();
  return (
    <div
      ref={root}
      class="relative min-w-0 flex-1"
      onFocusIn={() => setActive(true)}
      onFocusOut={(e: FocusEvent) =>
        !root?.contains(e.relatedTarget as Node | null) && setActive(false)
      }
      onInput={pickerKeys.onInput}
      onKeyDown={(e: KeyboardEvent & { currentTarget: HTMLElement }) => {
        if (e.key === "Escape" && active()) {
          e.stopPropagation();
          close();
        } else if (!e.isComposing) pickerKeys.onKeyDown(e);
      }}
    >
      <Field
        label="Search Reddit or Paste a Link"
        autofocus={props.autofocus}
        // Only a phone's opens focused, in a row that ends in Close Search.
        clearable={!props.autofocus}
        placeholder={desktop() ? "Search, r/name or link" : "Search Reddit"}
        value={text()}
        onChange={setText}
        autocomplete="off"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={openList() ? "true" : "false"}
        aria-controls={openList() ? listId : undefined}
        onClear={() => {
          setText("");
          if (spot().q) go({ q: "" });
        }}
      />
      <Show when={openList()}>
        {/* On phones it takes the screen's width under the header. */}
        <div
          id={listId}
          role="listbox"
          aria-label="Suggestions"
          class="popover absolute top-full left-0 z-(--layer-raised) mt-1.5 max-h-[60svh] w-full overflow-y-auto overscroll-contain p-1 max-md:fixed max-md:inset-x-2 max-md:top-auto max-md:w-auto"
          // Keeps the field focused through a press, so the press lands.
          onPointerDown={(e: PointerEvent) => e.preventDefault()}
        >
          <For each={rows()} keyed={(r) => r.key}>
            {(row) => (
              <button
                type="button"
                role="option"
                aria-selected="false"
                data-option
                tabindex={-1}
                class={`${LIST_ITEM} text-left text-sm data-highlighted:bg-default`}
                onClick={pick(() => row().run())}
              >
                <Show when={row().image} fallback={<Icon of={row().icon} class="text-muted" />}>
                  <img src={row().image} alt="" class="size-4 rounded-full" />
                </Show>
                <span class="min-w-0 flex-1 truncate">{row().label}</span>
                <Show when={row().hint}>
                  <span class="shrink-0 text-xs text-muted">{row().hint}</span>
                </Show>
              </button>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}
