import { useBeforeLeave, useLocation, useNavigate } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import { createEffect, Errored, lazy, Loading, onCleanup, onSettled, Show } from "solid-js";

import { departs, returnsWith } from "../../lib/back";
import { tell } from "../../lib/host";
import { attached } from "../../lib/ref";
import { STUDIO_KEYS, useShortcuts } from "../../lib/shortcuts";
import { desktop, hosted, inApp } from "../../lib/viewport";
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
import { NewProjectForm } from "../browse/new-project";
import { openLink, setBrowsing } from "../browse/open";
import { CharacterWizard } from "../characters/open";
import { highlightOnReveal } from "../gallery/reveal";
import { choices, kindAt, narrowFromLink } from "../gallery/state";
import { showIterate } from "../iterate/shown";
import { pagePath } from "../viewer/link";
import { ReportDialog } from "../viewer/report";
import { awayNotice, skipAway, useAwayNotice, useTitle } from "./away";
import { PageStack } from "./page-stack";
import {
  floatingChrome,
  isPage,
  layerTitle,
  page,
  setPage,
  setPagePlace,
  TABS,
  usePages,
} from "./pages";
import { pluginList } from "./plugins";
import { openShortcuts } from "./sheets";
import { TopBar } from "./top-bar";
import { UpdateBanner } from "./update-banner";

// Overlays that start closed load after the shell paints.
const Browser = lazy(() => import("../browse/browser").then((m) => ({ default: m.Browser })));
const Dialogs = lazy(() => import("../../ui/dialogs-view").then((m) => ({ default: m.Dialogs })));
// The composer's dock shows at once, so its code starts loading with the shell's, in its own chunk.
const dock = import("../composer/dock");
const Dock = lazy(() => dock.then((m) => ({ default: m.Dock })));
const InstallSheet = lazy(() => import("./install").then((m) => ({ default: m.InstallSheet })));
// Only the native app around Studio needs it.
const HostShell = lazy(() => import("./host").then((m) => ({ default: m.HostShell })));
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

/** The app signs in for itself. */
function SignedOut() {
  onSettled(() => void tell("signedOut", {}));
  return null;
}

function Content(props: { children: JSX.Element }) {
  const location = useLocation();
  return (
    <Show
      // Sign-in stands alone, without the shell.
      when={location.pathname !== "/sign-in"}
      fallback={hosted ? <SignedOut /> : <Loading>{props.children}</Loading>}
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
    const kind = kindAt(`/${page()}`);
    return page() === "dream" || (!!kind && choices(kind).view === "review");
  };
  useAwayNotice();
  useTitle();
  navigator.serviceWorker?.addEventListener("message", tapped);
  onCleanup(() => navigator.serviceWorker?.removeEventListener("message", tapped));
  useShortcuts("Studio", () => [
    { ...STUDIO_KEYS.help, run: openShortcuts },
    ...pages().map((p, i) => ({
      keys: String(i + 1),
      label: TABS[p].label,
      run: () => navigate(`/${p}`, { scroll: false }),
    })),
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
            {(n) => (
              <NewPill
                ref={attached((el: HTMLElement) => {
                  floatingChrome.el = el;
                  return () => {
                    if (floatingChrome.el === el) floatingChrome.el = undefined;
                  };
                })}
                label={n().message}
                deck={onDeck()}
                onClick={n().show}
              />
            )}
          </Show>
          <Show when={!inApp}>
            <Loading fallback={null}>
              <Dock />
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
      <ReportDialog />
      <NewProjectForm />
      <CharacterWizard />
      <Loading fallback={null}>
        <Dialogs />
        <ShortcutsSheet />
        <InstallSheet />
        <Browser />
        <Show when={hosted}>
          <HostShell />
        </Show>
      </Loading>
    </>
  );
}
