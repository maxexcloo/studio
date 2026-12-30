import { useBeforeLeave, useLocation, useNavigate } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import {
  createEffect,
  createMemo,
  createSignal,
  Errored,
  lazy,
  Loading,
  onCleanup,
  onSettled,
  Show,
} from "solid-js";

import { awayNotice } from "../../app/away-notice";
import { browsing, openLink, setBrowsing } from "../../app/browsing";
import { choices, kindAt, narrowFromLink } from "../../app/gallery-state";
import {
  barPage,
  isPage,
  layerTitle,
  page,
  setPage,
  setPagePlace,
  TABS,
  usePages,
} from "../../app/pages";
import { pluginList } from "../../app/plugins";
import { openShortcuts } from "../../app/sheets";
import { showIterate } from "../../app/trails";
import { pagePath } from "../../app/viewer-link";
import { whenIdle } from "../../app/warm";
import { departs, returnsWith } from "../../lib/back";
import { STUDIO_KEYS, useShortcuts } from "../../lib/shortcuts";
import { desktop, inApp } from "../../lib/viewport";
import { refetchFailed } from "../../queries/client";
import { hasPlugin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { CopyButton } from "../../ui/copy-button";
import { Empty } from "../../ui/empty";
import { newBuild } from "../../ui/guard";
import { NewPill } from "../../ui/new-pill";
import { Toaster } from "../../ui/notice-slot";
import { closeDialogs } from "../../ui/overlay";
import { openActivity } from "../activity/activity";
import { AccountGate } from "../auth/gate";
import { highlightOnReveal } from "../gallery/tile/reveal";
import "./slots";
import { skipAway, useAwayNotice, useTitle } from "./away";
import { PageStack } from "./page-stack";
import { docks, screens } from "./preload";
import { TopBar } from "./top-bar";
import { UpdateBanner } from "./update-banner";

// Overlays that start closed load after the shell paints.
const Browser = lazy(() => import("./browser").then((m) => ({ default: m.Browser })));
const CharacterWizard = lazy(() =>
  import("../characters/open").then((m) => ({ default: m.CharacterWizard })),
);
const Dialogs = lazy(() => import("../../ui/dialogs-view").then((m) => ({ default: m.Dialogs })));
const InstallSheet = lazy(() => import("./install").then((m) => ({ default: m.InstallSheet })));
const NewProjectForm = lazy(() =>
  import("../dream/new-project").then((m) => ({ default: m.NewProjectForm })),
);
const ReportDialog = lazy(() =>
  import("../viewer/report").then((m) => ({ default: m.ReportDialog })),
);
const ShortcutsSheet = lazy(() =>
  import("./shortcuts-sheet").then((m) => ({ default: m.ShortcutsSheet })),
);

const search = new URLSearchParams(location.search);
/** The browser this address opens and its place, as "/browse/reddit/r/pics/top?t=week" has them, and the page it was opened over. */
const [, linkedSource, linkedPath] =
  /^\/browse\/(reddit|civitai)(\/.*)?$/.exec(location.pathname) ?? [];
const linkedPlace = linkedPath ? linkedPath + location.search : "";
const linkedOver: string | undefined = history.state?.under;

export function App(props: { children: JSX.Element }) {
  return (
    <Errored
      fallback={(error, reset) => {
        const again = () => {
          refetchFailed();
          reset();
        };
        // Back online, it tries again by itself.
        window.addEventListener("online", again, { once: true });
        onCleanup(() => window.removeEventListener("online", again));
        return (
          newBuild(error(), { class: "h-dvh justify-center" }) ?? (
            <Empty
              class="h-dvh justify-center"
              action={
                <div class="flex flex-wrap justify-center gap-2">
                  <Button variant="secondary" onClick={again}>
                    Try Again
                  </Button>
                  <CopyButton
                    label="Copy Details"
                    variant="secondary"
                    size="md"
                    text={`${(error() as Error | undefined)?.stack ?? String(error())}\n${location.pathname}\n${navigator.userAgent}`}
                  >
                    Copy Details
                  </CopyButton>
                </div>
              }
            >
              {(error() as Error | undefined)?.message || "Something went wrong."}
            </Empty>
          )
        );
      }}
    >
      <Content>{props.children}</Content>
    </Errored>
  );
}

function Content(props: { children: JSX.Element }) {
  const location = useLocation();
  return (
    <Show
      // Sign-in stands alone, without the shell.
      when={location.pathname !== "/sign-in"}
      fallback={<Loading>{props.children}</Loading>}
    >
      <AccountGate>
        <Shell>{props.children}</Shell>
      </AccountGate>
    </Show>
  );
}

function Shell(props: { children: JSX.Element }) {
  const location = useLocation();
  const navigate = useNavigate();
  returnsWith((to, state) => navigate(to, { replace: true, state }));
  useBeforeLeave(departs);
  createEffect(
    // A viewer opened away from its gallery page keeps that page underneath.
    () => pagePath(location),
    (path) => {
      const name = path.split("/")[1] ?? "";
      if (isPage(name)) {
        setPage(name);
        setPagePlace(path);
        if (name === "iterate") showIterate(path);
      } else if (name === "compare") setPage("images");
    },
  );
  const pages = usePages();
  const me = useMe();
  // The composer's dock loads with the first address that shows it, else once this screen has
  // loaded, and stays. Browse's items go to it too.
  const [settled, setSettled] = createSignal(false);
  onSettled(() => whenIdle(() => setSettled(true)));
  const docked = createMemo<boolean>(
    (was) => !!was || settled() || !!browsing() || docks(location.pathname),
  );
  // A new Studio opens its first administrator's setup steps, once a load, so links in them lead out.
  let greeted = false;
  createEffect(
    // The root moves on to Images by itself first.
    () => !!me.data?.setup && location.pathname !== "/",
    (setup) => {
      if (!setup || greeted) return;
      greeted = true;
      if (!location.pathname.startsWith("/setup")) navigate("/setup", { replace: true });
    },
  );
  let linked = false,
    opened = false;
  createEffect(
    () => [me.isSuccess, layerTitle()] as const,
    ([ready, beneath]) => {
      if (!ready || opened) return;
      // Older links name the browser in the page's query: "?reddit=r/pics".
      const source =
        (linkedSource as "reddit" | "civitai" | undefined) ??
        (["reddit", "civitai"] as const).find((s) => search.has(s));
      if (!source) return void (opened = true);
      // The browser's own entry carries its address, so the page beneath drops it.
      if (!linked)
        navigate(linkedSource ? (linkedOver ?? "/images") : location.pathname, {
          replace: true,
          scroll: false,
        });
      linked = true;
      // Over Settings or Administration it waits for them, as the last to open takes the keys.
      if (/^\/(administration|dream-settings|settings)/.test(linkedOver ?? "") && !beneath) return;
      opened = true;
      if (!hasPlugin(me, source)) return;
      const place = linkedSource ? linkedPlace : search.get(source);
      if (place) openLink(source, place);
      else setBrowsing(source);
    },
  );
  // A page whose plugin is off goes to Images.
  createEffect(
    () => [page(), pages()] as const,
    ([p, list]) => {
      if (!list.includes(p)) navigate("/images", { replace: true });
    },
  );
  // A plugin's own address goes to Images too while it's off.
  createEffect(
    () => [location.pathname, me.isSuccess] as const,
    ([path, ready]) => {
      const off = pluginList.some(
        (p) => p.paths?.some((at) => path.startsWith(at)) && !hasPlugin(me, p.id),
      );
      if (ready && off) navigate("/images", { replace: true });
    },
  );
  // A link opens a view, narrows the gallery or shows a job in Activity (`?job=`); the address then drops the query, whatever it names, so a reload shows it whole.
  createEffect(
    () => [location.pathname, location.search, me.isSuccess] as const,
    ([path, search, ready]) => {
      const kind = kindAt(path);
      if (!ready || !kind || !search) return;
      narrowFromLink(kind, search, (id) => hasPlugin(me, id));
      navigate(path, { replace: true, scroll: false });
      const job = Number(new URLSearchParams(search).get("job"));
      if (job) openActivity(job);
    },
  );
  // A tapped notification's address, from the service worker (`pwa/sw.ts`); an item it opens is
  // picked out in its gallery as the viewer closes.
  const tapped = (e: MessageEvent<{ open?: string }>) => {
    if (!e.data?.open) return;
    const url = new URL(e.data.open);
    closeDialogs();
    setBrowsing(undefined);
    const [, gallery, id] = url.pathname.split("/");
    if (kindAt(`/${gallery}`) && Number(id)) highlightOnReveal(Number(id));
    skipAway();
    navigate(url.pathname + url.search + url.hash);
  };
  // Dream and a gallery in Review show a deck.
  const onDeck = () => {
    const kind = kindAt(`/${barPage()}`);
    return barPage() === "dream" || (!!kind && choices(kind).view === "review");
  };
  useAwayNotice();
  useTitle();
  navigator.serviceWorker?.addEventListener("message", tapped);
  onCleanup(() => navigator.serviceWorker?.removeEventListener("message", tapped));
  useShortcuts("Studio", () => [
    ...pages().map((p, i) => ({
      keys: String(i + 1),
      label: TABS[p].label,
      run: () => navigate(`/${p}`, { scroll: false }),
    })),
    { ...STUDIO_KEYS.help, run: openShortcuts },
    { ...STUDIO_KEYS.composer, run: () => navigate("/create") },
  ]);
  return (
    <>
      <div
        data-shell
        class="fixed inset-x-(--content-inset) top-(--vvtop) flex h-(--visual-viewport-height) flex-col bg-background pt-[env(safe-area-inset-top)] before:pointer-events-none before:absolute before:inset-x-0 before:-top-1 before:h-1 before:bg-background"
      >
        <Show when={!inApp}>
          <TopBar />
          <Show when={!desktop()}>
            <UpdateBanner />
          </Show>
        </Show>
        <div class="relative flex min-h-0 flex-1 flex-col">
          <Show when={!inApp}>
            <PageStack />
          </Show>
          <Show when={!inApp && awayNotice()}>
            {(n) => <NewPill label={n().message} deck={onDeck()} onClick={n().show} />}
          </Show>
          <Show when={!inApp}>
            <Loading fallback={null}>
              <Show when={docked()}>
                <screens.dock />
              </Show>
            </Loading>
          </Show>
        </div>
        <Loading>{props.children}</Loading>
      </div>
      <Toaster>
        <Show when={desktop()}>
          <UpdateBanner />
        </Show>
      </Toaster>
      <Loading fallback={null}>
        <ReportDialog />
        <NewProjectForm />
        <CharacterWizard />
        <Dialogs />
        <ShortcutsSheet />
        <InstallSheet />
        <Browser />
      </Loading>
    </>
  );
}
