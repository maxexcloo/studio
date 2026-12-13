import { useLocation, useNavigate } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import { createEffect, Errored, Loading, Show } from "solid-js";
import { Toaster } from "solid-sonner";

import { useShortcuts } from "../../lib/shortcuts";
import { refetchFailed } from "../../queries/client";
import { hasPlugin, useMe } from "../../queries/settings";
import { dark } from "../../theme/presets";
import { Button } from "../../ui/button";
import { Empty } from "../../ui/empty";
import { AccountGate } from "../auth/gate";
import { Browser } from "../browse/browser";
import { setBrowsing } from "../browse/open";
import { Dock } from "../composer/dock";
import { narrowFromLink } from "../gallery/state";
import { ConnectRadiance } from "../settings/connect-radiance";
import { viewerChat } from "../viewer/link";
import { ReportDialog } from "../viewer/report";
import { trackFinishedAway } from "./finished-away";
import { InstallSheet } from "./install";
import { Pager } from "./pager";
import { isPage, page, setPage, TABS, usePages } from "./pages";
import { openShortcuts, ShortcutsSheet } from "./shortcuts-sheet";
import { TopBar } from "./top-bar";
import { UpdateBanner } from "./update-banner";

const search = new URLSearchParams(location.search);
trackFinishedAway();

export function App(props: { children: JSX.Element }) {
  return (
    <Errored
      fallback={(error, reset) => (
        <Empty
          class="h-dvh justify-center"
          action={
            <Button
              variant="secondary"
              onClick={() => {
                refetchFailed();
                reset();
              }}
            >
              Try Again
            </Button>
          }
        >
          {error instanceof Error && error.message ? error.message : "Something went wrong."}
        </Empty>
      )}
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
    () => [location.pathname.split("/")[1], viewerChat(location.search)?.chat] as const,
    ([name, chat]) => {
      // A viewer opened from a chat keeps Chat underneath.
      if (chat) setPage("chat");
      else if (isPage(name)) setPage(name);
      else if (name === "compare")
        setPage(location.pathname.startsWith("/compare/dream/") ? "dream" : "images");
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
      if (source && hasPlugin(me, source)) setBrowsing(source);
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
      const plugin = path.startsWith("/compare/dream/") ? "dream" : "compare";
      if (ready && path.startsWith("/compare/") && !hasPlugin(me, plugin))
        navigate("/images", { replace: true });
    },
  );
  // Chat's links narrow the gallery; the address then drops the query so a reload shows it whole.
  createEffect(
    () => [location.pathname, location.search] as const,
    ([path, search]) => {
      const kind = path === "/images" ? "image" : path === "/videos" ? "video" : undefined;
      if (kind && narrowFromLink(kind, search)) navigate(path, { replace: true, scroll: false });
    },
  );
  useShortcuts("Studio", [
    { keys: "?", label: "Keyboard Shortcuts", run: openShortcuts },
    ...pages().map((p, i) => ({
      keys: String(i + 1),
      label: TABS[p].label,
      run: () => navigate(`/${p}`),
    })),
    { keys: "n", label: "Open Composer", run: () => navigate("/create") },
  ]);
  return (
    <>
      <div
        data-shell
        class="fixed inset-x-0 top-0 flex h-(--visual-viewport-height) translate-y-(--vvtop) flex-col pt-[env(safe-area-inset-top)]"
      >
        <TopBar />
        <UpdateBanner />
        <div class="relative flex min-h-0 flex-1 flex-col">
          <Pager />
          <Dock />
        </div>
        <Loading>{props.children}</Loading>
      </div>
      {/* Outside the shell's stacking context, so banners show over the viewer too; they sit below the header and page toolbar and swipe away. */}
      <Toaster
        theme={dark() ? "dark" : "light"}
        position="top-center"
        offset={{ top: "calc(env(safe-area-inset-top) + 7rem)" }}
        mobileOffset={{
          top: "calc(env(safe-area-inset-top) + 6.75rem)",
          left: "var(--page-inset)",
          right: "var(--page-inset)",
        }}
        style={{ "--width": "36rem" }}
        toastOptions={{ class: "studio-toast" }}
      />
      <ShortcutsSheet />
      <ConnectRadiance />
      <InstallSheet />
      <ReportDialog />
      <Browser />
    </>
  );
}
