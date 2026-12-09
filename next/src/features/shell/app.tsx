import { useLocation, useNavigate } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import { createEffect, Loading, Show } from "solid-js";
import { Toaster } from "solid-sonner";

import { startHud } from "../../lib/hud";
import { useShortcuts } from "../../lib/shortcuts";
import { dark } from "../../theme/presets";
import { Browser } from "../browse/browser";
import { openBrowser } from "../browse/open";
import { Dock } from "../composer/dock";
import { local } from "../settings/local";
import { ReportDialog } from "../viewer/report";
import { InstallSheet } from "./install";
import { Pager } from "./pager";
import { isPage, PAGES, setPage } from "./pages";
import { openShortcuts, ShortcutsSheet } from "./shortcuts-sheet";
import { TopBar } from "./top-bar";
import { UpdateBanner } from "./update-banner";

/** `?hud=1` before the hash (`/next/images?hud=1`) or the Performance HUD setting turns the HUD on. */
const search = new URLSearchParams(location.search);
const hud = search.has("hud") || local.hud;
/** `?reddit=` or `?civitai=` opens that browser over the page, as Studio's links do. */
if (search.has("reddit")) openBrowser("reddit");
else if (search.has("civitai")) openBrowser("civitai");
/** Pages that stand alone, without the shell. */
const BARE = ["/", "/sign-in"];

export function App(props: { children: JSX.Element }) {
  const location = useLocation();
  if (hud) startHud();
  return (
    <Show
      when={!BARE.includes(location.pathname) && !location.pathname.startsWith("/share/")}
      fallback={<Loading>{props.children}</Loading>}
    >
      <Shell>{props.children}</Shell>
    </Show>
  );
}

function Shell(props: { children: JSX.Element }) {
  const location = useLocation();
  const navigate = useNavigate();
  createEffect(
    () => location.pathname.split("/")[1],
    (name) => {
      if (isPage(name)) setPage(name);
      else if (name === "compare") setPage("images");
    },
  );
  useShortcuts("Studio", [
    { keys: "?", label: "Keyboard Shortcuts", run: openShortcuts },
    ...PAGES.map((p, i) => ({ keys: String(i + 1), label: p, run: () => navigate(`/${p}`) })),
    { keys: "n", label: "Open the composer", run: () => navigate("/create") },
  ]);
  return (
    <>
      <div class="fixed inset-x-0 top-0 flex h-(--visual-viewport-height) translate-y-(--vvtop) flex-col pt-[env(safe-area-inset-top)]">
        <TopBar />
        <UpdateBanner />
        <div class="relative flex min-h-0 flex-1 flex-col">
          <Pager />
          <Dock />
        </div>
        <Loading>{props.children}</Loading>
      </div>
      {/* Outside the shell's stacking context, so banners show over the viewer too; they sit below the header and swipe away. */}
      <Toaster
        theme={dark() ? "dark" : "light"}
        position="top-center"
        offset={{ top: "calc(env(safe-area-inset-top) + 3.75rem)" }}
        mobileOffset={{ top: "calc(env(safe-area-inset-top) + 3.5rem)" }}
        toastOptions={{ class: "studio-toast" }}
      />
      <ShortcutsSheet />
      <InstallSheet />
      <ReportDialog />
      <Browser />
    </>
  );
}
