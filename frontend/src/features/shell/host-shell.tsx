import { useLocation, useNavigate } from "@solidjs/router";
import { createEffect, onCleanup } from "solid-js";

import { leave } from "../../lib/back";
import type { HostItem, HostState } from "../../lib/host";
import { cover, hostChanged, iconIn, onHostChanged, tell } from "../../lib/host-bars";
import { desktop, wide } from "../../lib/viewport";
import { connection } from "../../queries/events";
import { useMe } from "../../queries/settings";
import { theme } from "../../theme/presets";
import { heldRows, loadSymbols, menus, symbolIn } from "../../ui/host-menu";
import { closeDialogs } from "../../ui/overlay";
import { notice, toast } from "../../ui/toast";
import { useBrowseItems } from "../browse/entries";
import { browsing, setBrowsing, viewing } from "../browse/open";
import { kindAt } from "../gallery/state";
import { beneath, page, type Page, pagePlace, usePages } from "./pages";

const LAYERS = /^\/(settings|administration|dream-settings|library|setup|compare|storyboard)(\/|$)/;
const CONTROLS = "a[href], button, input";

const all = (selector: string, within: ParentNode = document) => [
  ...within.querySelectorAll<HTMLElement>(selector),
];
const shows = (el: Element) => el.getClientRects().length > 0;

/** Each control the app was last told of, by the id it was given. */
const ids = new WeakMap<Element, string>();
let controls = new Map<string, HTMLElement>();
let next = 0;
const idOf = (el: HTMLElement) => {
  const id = ids.get(el) ?? String(++next);
  ids.set(el, id);
  controls.set(id, el);
  return id;
};

/** A control's words, without its count or what only a screen reader hears. */
const words = (el: Element) => {
  const copy = el.cloneNode(true) as Element;
  for (const x of copy.querySelectorAll(".sr-only, [data-count], [role=progressbar], svg"))
    x.remove();
  return copy.textContent!.trim().replace(/\s+/g, " ");
};

function read(el: HTMLElement): HostItem {
  const progress = el.querySelector("[role=progressbar]")?.getAttribute("aria-valuenow");
  const text = words(el);
  const label = el.getAttribute("aria-label") ?? text;
  return {
    id: idOf(el),
    label,
    text: el.hasAttribute("aria-label") || !text ? undefined : text,
    symbol: iconIn(el) && symbolIn(el),
    menu: el.dataset.hostMenu,
    role:
      "activity" in el.dataset
        ? "activity"
        : label === "Account"
          ? "account"
          : el.classList.contains("button--brand")
            ? "primary"
            : undefined,
    on: el.getAttribute("aria-pressed") === "true" || undefined,
    danger: el.matches(".text-danger, .button--danger") || undefined,
    disabled: el.matches(":disabled, [aria-disabled=true]") || undefined,
    badge: el.querySelector("[data-count]")?.textContent ?? undefined,
    progress: progress ? Number(progress) / 100 : undefined,
    picture: el.querySelector("img")?.currentSrc || undefined,
  };
}

/** What lies on top: a page over everything, Settings and its like, else the shown page. */
const top = () =>
  all("[data-screen]:not([inert])").at(-1) ??
  all(".layer-content").at(-1) ??
  document.querySelector<HTMLElement>(".page-view:not([data-hidden])") ??
  document.body;
const bars = (kind: string, within: ParentNode = document) =>
  all(`[data-host-bar="${kind}"]`, within).filter(
    (el) => !el.closest(".boxed, .popover") && shows(el),
  );

/** How much of the page's foot a message box or a bar takes, which a notice stands over. */
const foot = () => {
  const over = all("[data-popup-anchor], [role=toolbar]")
    .filter((el) => shows(el) && !el.closest("[inert]"))
    .map((el) => el.getBoundingClientRect())
    .filter((r) => r.bottom > innerHeight - 160 && r.top > innerHeight / 2);
  return Math.round(Math.max(0, ...over.map((r) => innerHeight - r.top)));
};

/**
 * Says where Studio is to Studio Web, the native app around it, and answers it: the tabs, the bar's
 * title and controls and what covers them all come from the controls already on the page.
 */
export function HostShell() {
  const location = useLocation();
  const navigate = useNavigate();
  const pages = usePages();
  const me = useMe();
  const browse = useBrowseItems();
  let gallery: Page = "images";
  let source: "civitai" | "reddit" | undefined;
  let last = "";
  let was = "";

  const tabs = () => ["gallery", ...pages().filter((p) => !kindAt(`/${p}`))];
  // A phone's tabs have room for five with Create, so there Browse may open over the page instead.
  const browseTab = () => desktop() || tabs().length < 4;
  const place = () =>
    browsing() && browseTab() ? "browse" : kindAt(`/${page()}`) ? "gallery" : page();
  const stack = () => {
    const [, name, id] = pagePlace().split("/");
    const out: string[] = [];
    if (browsing()) return browseTab() ? out : ["browse"];
    if (!wide() && (name === "chat" || name === "iterate") && id) out.push(`${name}/${id}`);
    const [layer] = LAYERS.exec(location.pathname) ?? [];
    if (layer) {
      out.push(layer.replaceAll("/", ""));
      if (/^\/storyboard\/./.test(location.pathname)) out.push(location.pathname.slice(1));
    }
    return out;
  };
  const publish = () => {
    if (!me.isSuccess) return;
    controls = new Map();
    const scope = top();
    const here = place();
    const levels = stack();
    const items: HostItem[] = [];
    let title = "",
      subtitle: string | undefined,
      titleMenu: string | undefined,
      search: HostState["search"];
    for (const bar of bars("top", scope)) {
      const named = bar.querySelector<HTMLElement>("[data-host=title]");
      if (named) {
        title ||= words(named);
        const beneath = named.nextElementSibling;
        if (beneath?.matches("p")) subtitle ??= words(beneath) || undefined;
        titleMenu ??= named.querySelector<HTMLElement>("[data-host-menu]")?.dataset.hostMenu;
      }
      for (const el of all(CONTROLS, bar)) {
        if (!shows(el) || el.closest("[data-host=title], [data-host=back]")) continue;
        if (el instanceof HTMLInputElement)
          search ??= { id: idOf(el), label: el.placeholder, text: el.value };
        // A field's own clear button is the app's.
        else if (!el.closest('[data-slot="field"], .field') && !el.ariaLabel?.startsWith("Clear"))
          items.push(read(el));
      }
    }
    if (!title && levels.length) title = scope.getAttribute("aria-label") ?? "";
    const shell = bars("account").at(-1);
    let segments: HostState["segments"];
    if (shell) {
      for (const el of all("[data-activity], [aria-label=Account]", shell)) items.push(read(el));
      const kinds = all("[data-host=segments] :is(a, button)", shell).filter(
        (el) => browsing() || kindAt(`/${el.dataset.page}`),
      );
      if ((browsing() || (!levels.length && here === "gallery")) && kinds.length > 1)
        segments = {
          value: kinds.filter((el) => el.ariaCurrent).map(idOf)[0] ?? "",
          options: kinds.map((el) => ({ id: idOf(el), label: el.ariaLabel!, symbol: symbolIn(el) })),
        };
    }
    const viewer =
      viewing() ||
      (!!kindAt(`/${location.pathname.split("/")[1]}`) && /\/\d+$/.test(location.pathname));
    const dream = document.querySelector("[data-page=dream] [data-count]")?.textContent;
    const state: HostState = {
      place: here,
      places: [...tabs(), ...(browse().length && browseTab() ? ["browse"] : [])],
      stack: levels,
      title,
      subtitle,
      titleMenu,
      items,
      search,
      segments,
      badges: dream ? { dream: Number.parseInt(dream, 10) } : {},
      cover: viewer ? "viewer" : cover(),
      tabs: !levels.length,
      foot: foot() || undefined,
    };
    const text = JSON.stringify(state);
    if (text === last) return;
    last = text;
    document.documentElement.toggleAttribute("data-host-tabs", state.tabs);
    void tell("state", state);
    const at = JSON.stringify([here, levels, page()]);
    if (at === was) return;
    was = at;
    requestAnimationFrame(() => requestAnimationFrame(() => void tell("painted", {})));
  };
  onHostChanged(publish);
  createEffect(
    () => [
      browsing(),
      desktop(),
      location.pathname,
      me.isSuccess,
      page(),
      pagePlace(),
      pages().length,
      viewing(),
      wide(),
    ],
    () => {
      if (kindAt(`/${page()}`)) gallery = page();
      source = browsing() ?? source;
      hostChanged();
      // What the route opened, a lazy screen included, is on the page a frame later.
      requestAnimationFrame(() => hostChanged());
    },
  );
  void loadSymbols().then(() => {
    hostChanged();
    requestAnimationFrame(() => requestAnimationFrame(() => void tell("ready", {})));
  });

  createEffect(connection, (status) => void tell("connection", { status }));

  let shown: string | undefined;
  createEffect(notice, (n) => {
    if (!n) {
      if (shown) void tell("notice", { id: shown, message: "", kind: "" });
      return void (shown = undefined);
    }
    shown = String(n.id);
    void tell("notice", { id: shown, message: n.message, kind: n.kind, action: n.action?.label });
    hostChanged();
    if (!Number.isFinite(n.duration)) return;
    const timer = setTimeout(() => toast.dismiss(n.id), n.duration);
    return () => clearTimeout(timer);
  });

  const root = document.documentElement;
  const canvas = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true })!;
  const probe = document.createElement("span");
  document.body.append(probe);
  const colour = (name: string) => {
    probe.style.color = `var(${name})`;
    canvas.fillStyle = getComputedStyle(probe).color;
    canvas.fillRect(0, 0, 1, 1);
    const [r, g, b] = canvas.getImageData(0, 0, 1, 1).data;
    return `#${[r, g, b].map((n) => n!.toString(16).padStart(2, "0")).join("")}`;
  };
  // Paints the bars to match, following the system's scheme where the theme does.
  const paint = () =>
    void tell("theme", {
      accent: colour("--accent"),
      background: colour("--background"),
      dark: root.dataset.theme === "dark",
      mode: theme.mode,
    });
  const themed = new MutationObserver(paint);
  themed.observe(root, {
    attributeFilter: ["data-theme", "data-preset", "data-accent", "data-black"],
  });
  paint();

  const go = (path: string) => {
    closeDialogs();
    setBrowsing(undefined);
    navigate(path);
  };
  const tab = (p: Page) => document.querySelector<HTMLElement>(`[data-page="${p}"]`)?.click();
  const answers = {
    /** Says everything again, as to a bar just drawn. */
    state: () => {
      last = "";
      publish();
    },
    press: (id: string) => controls.get(id)?.click(),
    search: (id: string, text: string) => {
      const field = controls.get(id);
      if (!(field instanceof HTMLInputElement) || field.value === text) return;
      // As typing does: the framework's own setter would take the change for its own.
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, text);
      field.dispatchEvent(new InputEvent("input", { bubbles: true }));
    },
    menu: (id: string) => menus.get(id)?.read(),
    rows: (id: string, row: number) => menus.get(id)?.rows(row),
    pick: (id: string, row: number) => menus.get(id)?.pick(row),
    hold: heldRows,
    act: () => {
      const n = notice();
      n?.action?.onClick();
      if (n) toast.dismiss(n.id);
    },
    place: (to: string) => {
      if (to === "browse") {
        if (browsing()) return;
        if (source) setBrowsing(source);
        else browse()[0]?.onSelect?.();
        return;
      }
      if (browsing()) {
        setBrowsing(undefined);
        // Back on the page it was over, which only another tab leaves.
        if (to === (kindAt(`/${page()}`) ? "gallery" : page())) return;
      }
      tab(to === "gallery" ? gallery : (to as Page));
    },
    open: go,
    back: () => {
      if (browsing()) return void setBrowsing(undefined);
      const back = top().querySelector<HTMLElement>("[data-host=back]");
      const button = back?.matches("button") ? back : back?.querySelector("button");
      if (button) button.click();
      else leave(() => navigate(beneath(), { replace: true, scroll: false }));
    },
  };
  (window as unknown as { studioHost: typeof answers }).studioHost = answers;
  onCleanup(() => {
    themed.disconnect();
    probe.remove();
  });
  return null;
}
