import { useLocation, useNavigate } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import { createEffect, Errored, lazy, Loading, onCleanup, Show } from "solid-js";

import { SHORTCUTS, useShortcuts } from "../../lib/shortcuts";
import { refetchFailed } from "../../queries/client";
import { hasPlugin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { CopyButton } from "../../ui/copy-button";
import { Dialogs } from "../../ui/dialogs";
import { Empty } from "../../ui/empty";
import { newBuild } from "../../ui/guard";
import { AccountGate } from "../auth/gate";
import { openLink, setBrowsing } from "../browse/open";
import { highlightOnReveal } from "../gallery/reveal";
import { kindAt, narrowFromLink } from "../gallery/state";
import { pagePath } from "../viewer/link";
import { ReportDialog } from "../viewer/report";
import { skipAway, useAwayNotice, useAwayTitle } from "./away";
import { PageStack } from "./page-stack";
import { isPage, page, setPage, TABS, usePages } from "./pages";
import { problemUILoaded } from "./problem-report";
import { openShortcuts } from "./sheets";
import { TopBar } from "./top-bar";
import { UpdateBanner, useReleaseNotice } from "./update-banner";

// Overlays that start closed load after the shell paints.
const Browser = lazy(() => import("../browse/browser").then((m) => ({ default: m.Browser })));
const ConnectRadiance = lazy(() =>
  import("../settings/connect-radiance").then((m) => ({ default: m.ConnectRadiance })),
);
const CrashReport = lazy(() => import("./crash-report").then((m) => ({ default: m.CrashReport })));
// The composer's dock shows at once, so its code starts loading with the shell's, in its own chunk.
const dock = import("../composer/dock");
const Dock = lazy(() => dock.then((m) => ({ default: m.Dock })));
const InstallSheet = lazy(() => import("./install").then((m) => ({ default: m.InstallSheet })));
const ProblemReportUI = lazy(() =>
  import("./problem-report-ui").then((m) => ({ default: m.ProblemReportUI })),
);
const ShortcutsSheet = lazy(() =>
  import("./shortcuts-sheet").then((m) => ({ default: m.ShortcutsSheet })),
);

const search = new URLSearchParams(location.search);

export function App(props: { children: JSX.Element }) {
  return (
    <Errored
      fallback={(error, reset) =>
        newBuild(error(), { class: "h-dvh justify-center" }) ?? (
          <Empty
            class="h-dvh justify-center"
            action={
              <div class="flex flex-wrap justify-center gap-2">
                <Button
                  variant="secondary"
                  onClick={() => {
                    refetchFailed();
                    reset();
                  }}
                >
                  Try Again
                </Button>
                {/* The account menu's Report Problem is out of reach here, so this screen reports and copies the details. */}
                {/* Its code loads here; when that fails too, the screen keeps its other buttons. */}
                <Errored fallback={null}>
                  <Loading fallback={null}>
                    <CrashReport error={error()} />
                  </Loading>
                </Errored>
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
      }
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
  createEffect(
    // A viewer opened away from its gallery page keeps that page underneath.
    () => pagePath(location),
    (path) => {
      const name = path.split("/")[1] ?? "";
      if (isPage(name)) setPage(name);
      else if (name === "compare") setPage("images");
    },
  );
  const pages = usePages();
  const me = useMe();
  let linked = false;
  createEffect(
    () => me.isSuccess,
    (ready) => {
      if (!ready || linked) return;
      linked = true;
      const source = (["reddit", "civitai"] as const).find((s) => search.has(s));
      if (!source) return;
      // The browser's own entry carries its address, so the page beneath drops it.
      navigate(location.pathname, { replace: true, scroll: false });
      if (!hasPlugin(me, source)) return;
      const place = search.get(source);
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
  // A comparison whose plugin is off goes to Images too.
  createEffect(
    () => [location.pathname, me.isSuccess] as const,
    ([path, ready]) => {
      if (ready && path.startsWith("/compare/") && !hasPlugin(me, "compare"))
        navigate("/images", { replace: true });
    },
  );
  // A link opens a view or narrows the gallery; the address then drops the query so a reload shows it whole.
  createEffect(
    () => [location.pathname, location.search, me.isSuccess] as const,
    ([path, search, ready]) => {
      const kind = kindAt(path);
      if (ready && kind && narrowFromLink(kind, search, (id) => hasPlugin(me, id)))
        navigate(path, { replace: true, scroll: false });
    },
  );
  // A tapped notification's address, from the service worker (`pwa/sw.ts`); an item it opens is
  // picked out in its gallery as the viewer closes.
  const opened = (e: MessageEvent<{ open?: string }>) => {
    if (!e.data?.open) return;
    const url = new URL(e.data.open);
    setBrowsing(undefined);
    const [, gallery, id] = url.pathname.split("/");
    if (kindAt(`/${gallery}`) && Number(id)) highlightOnReveal(Number(id));
    skipAway();
    navigate(url.pathname + url.search + url.hash);
  };
  useAwayNotice();
  useAwayTitle();
  useReleaseNotice();
  navigator.serviceWorker?.addEventListener("message", opened);
  onCleanup(() => navigator.serviceWorker?.removeEventListener("message", opened));
  useShortcuts("Studio", () => [
    { ...SHORTCUTS.Studio.help, run: openShortcuts },
    ...pages().map((p, i) => ({
      keys: String(i + 1),
      label: TABS[p].label,
      run: () => navigate(`/${p}`, { scroll: false }),
    })),
    { ...SHORTCUTS.Studio.composer, run: () => navigate("/create") },
  ]);
  return (
    <>
      <div
        data-shell
        class="fixed inset-x-(--content-inset) top-0 flex h-(--visual-viewport-height) translate-y-(--vvtop) flex-col pt-[env(safe-area-inset-top)]"
      >
        <TopBar />
        <UpdateBanner />
        <div class="relative flex min-h-0 flex-1 flex-col">
          <PageStack />
          <Loading fallback={null}>
            <Dock />
          </Loading>
        </div>
        <Loading>{props.children}</Loading>
      </div>
      <ReportDialog />
      <Dialogs />
      <Show when={problemUILoaded()}>
        <Loading fallback={null}>
          <ProblemReportUI />
        </Loading>
      </Show>
      <Loading fallback={null}>
        <ShortcutsSheet />
        <ConnectRadiance />
        <InstallSheet />
        <Browser />
      </Loading>
    </>
  );
}
