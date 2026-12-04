import { AppShell, FocusTrap } from "@mantine/core";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, Suspense, useEffect } from "react";
import { Navigate, Route, Routes, useLocation, useNavigate } from "react-router";

import { AccountGate, useAccount, useGroupFeature, useIsAdmin } from "./features/auth/AccountGate";
import { useRemembered } from "./features/auth/useRemembered";
import { ChatPage } from "./features/chat/ChatPage";
import { GalleryPage, loadReview } from "./features/gallery/GalleryPage";
import { loadZoomImage } from "./features/gallery/lazyZoomImage";
import { loadMediaComparison } from "./features/gallery/MediaViewer";
import { viewerPathId } from "./features/gallery/viewerLink";
import { GenerationProvider } from "./features/generation/GenerationProvider";
import { LibraryTitle } from "./features/library/LibraryNavigation";
import { SettingsTitle } from "./features/settings/SettingsNavigation";
import { AppHeader } from "./features/shell/AppHeader";
import { useAppearance } from "./ui/Appearance";
import { lazyLoaded } from "./ui/lazyLoaded";
import { LoadingState } from "./ui/LoadingState";
import { PhoneModal } from "./ui/PhoneModal";
import { closeWhenTop } from "./ui/popupClicks";
import { useHeldWhile } from "./ui/useHeldWhile";
import { DialogKeyboard } from "./ui/useKeyboard";
import { useLastWhileClosing } from "./ui/useLastWhileClosing";
import { usePhone } from "./ui/usePhone";
import { workspaceModal } from "./ui/workspaceModal";
const [CivitaiBrowser] = lazyLoaded(() =>
  import("./features/civitai/CivitaiBrowser").then((module) => module.CivitaiBrowser),
);
const [ComparePage, loadCompare] = lazyLoaded(() =>
  import("./features/compare/ComparePage").then((module) => module.ComparePage),
);
const [DreamPage, loadDream] = lazyLoaded(() =>
  import("./features/dream/DreamPage").then((module) => module.DreamPage),
);
const [LibraryPage, loadLibrary] = lazyLoaded(() =>
  import("./features/library/LibraryPage").then((module) => module.LibraryPage),
);
const [SettingsPage, loadSettings] = lazyLoaded(() =>
  import("./features/settings/SettingsPage").then((module) => module.SettingsPage),
);
const noSections: Partial<Record<"library" | "settings", string>> = {};
function Workspace() {
  const { appearance } = useAppearance();
  const client = useQueryClient();
  const admin = useIsAdmin();
  const multiUser = useAccount().data?.mode === "multi-user";
  const dream = useGroupFeature("dream");
  const location = useLocation();
  const navigate = useNavigate();
  const phone = usePhone();
  const overlay =
    location.pathname === "/library"
      ? "library"
      : location.pathname === "/settings"
        ? "settings"
        : null;
  // Library or Settings keeps showing where it was while it fades out.
  const panelLocation = useLastWhileClosing(overlay ? location : null) ?? location;
  const panel = panelLocation.pathname === "/library" ? "library" : "settings";
  const atPanel = (element: ReactNode) => (
    <Routes location={panelLocation}>
      <Route path="*" element={element} />
    </Routes>
  );
  // Opening Library or Settings resumes the last section.
  const [sections, setSections] = useRemembered("sections", noSections);
  useEffect(() => {
    if (overlay && location.hash) setSections((saved) => ({ ...saved, [overlay]: location.hash }));
  }, [overlay, location.hash, setSections]);
  const resumeSection = !location.hash && overlay && sections[overlay];
  const sectionRedirect = resumeSection ? { hash: resumeSection, search: location.search } : null;
  // Warm the other modes, panels and media tools once the signed-in workspace is idle.
  useEffect(() => {
    const preload = () => {
      void loadCompare();
      void loadDream();
      void loadLibrary();
      void loadSettings();
      if (admin)
        void import("./features/settings/SettingsPage").then(({ prefetchSettingsCounts }) =>
          prefetchSettingsCounts(client, multiUser),
        );
      void loadReview();
      void loadMediaComparison();
      void loadZoomImage();
    };
    if (window.requestIdleCallback) {
      const handle = window.requestIdleCallback(preload, { timeout: 3000 });
      return () => window.cancelIdleCallback(handle);
    }
    const handle = window.setTimeout(preload, 1000);
    return () => window.clearTimeout(handle);
  }, [admin, client, multiUser]);
  const background = location.state?.backgroundLocation || {
    pathname: "/images",
    search: "",
    hash: "",
  };
  const workspaceLocation = overlay ? background : location;
  const mode = workspaceLocation.pathname;
  const gallery = /^\/(?:images|videos?)(?:\/|$)/.test(mode);
  // The viewer covers the header, which keeps its last render while the viewer steps.
  const header = useHeldWhile(
    <AppHeader mode={mode} />,
    !overlay && Boolean(viewerPathId(location.pathname)),
  );
  if (mode.startsWith("/dream") && !dream) return <Navigate to="/images" replace />;
  return (
    <AppShell
      // The installed app draws under the status bar, so the header grows by its inset.
      header={{ height: "var(--studio-header-height)" }}
      padding={{ base: "sm", md: "lg" }}
      // The header and the page's sticky controls follow one inset in the same frame.
      transitionDuration={0}
    >
      <AppShell.Header withBorder={!gallery}>{header}</AppShell.Header>
      <AppShell.Main>
        <div
          className="studio-page studio-content"
          style={{
            maxWidth: appearance.layout === "fixed" ? "var(--studio-workspace-width)" : undefined,
          }}
        >
          <ChatPage location={workspaceLocation} />
          <Routes location={workspaceLocation}>
            <Route path="/images/:id?" element={<GalleryPage activeRouteKey={location.key} />} />
            <Route path="/videos/:id?" element={<GalleryPage activeRouteKey={location.key} />} />
            <Route path="/video" element={<GalleryPage activeRouteKey={location.key} />} />
            <Route path="/chat/*" element={null} />
            <Route
              path="/compare/:id"
              element={
                <Suspense fallback={<LoadingState fill label="Loading Comparison" />}>
                  <ComparePage />
                </Suspense>
              }
            />
            {["/dream/:view?", "/dream/projects/:projectId"].map((path) => (
              <Route
                key={path}
                path={path}
                element={
                  <Suspense fallback={<LoadingState fill label="Loading Dream" />}>
                    <DreamPage />
                  </Suspense>
                }
              />
            ))}
            <Route path="*" element={<Navigate to="/images" replace />} />
          </Routes>
        </div>
      </AppShell.Main>
      <PhoneModal
        id="workspace"
        opened={!!overlay}
        onClose={closeWhenTop("workspace", () =>
          location.state?.backgroundLocation
            ? navigate(-1)
            : navigate("/images", { replace: true }),
        )}
        title={
          phone
            ? atPanel(panel === "library" ? <LibraryTitle /> : <SettingsTitle />)
            : panel === "library"
              ? "Library"
              : "Settings"
        }
        closeButtonProps={{
          "aria-label": `Close ${panel === "library" ? "Library" : "Settings"}`,
        }}
        size={workspaceModal.size}
        styles={{
          content: {
            height: phone ? "100dvh" : workspaceModal.height,
            display: "flex",
            flexDirection: "column",
          },
          header: { flexShrink: 0 },
          // A step above its sections' headings.
          title: { fontSize: "var(--mantine-h3-font-size)" },
          // The size container WorkspaceSections' navigation fills.
          body: { flex: 1, minHeight: 0, overflowY: "auto", containerType: "size" },
        }}
      >
        {/* Initial focus lands here, so the close button doesn't show a focus ring on open. */}
        <FocusTrap.InitialFocus />
        {sectionRedirect ? (
          <Navigate
            to={{ pathname: location.pathname, ...sectionRedirect }}
            replace
            state={location.state}
          />
        ) : (
          atPanel(
            panel === "library" ? (
              <Suspense fallback={<LoadingState label="Loading Library" fill />}>
                <LibraryPage />
              </Suspense>
            ) : (
              <Suspense fallback={<LoadingState label="Loading Settings" fill />}>
                <SettingsPage />
              </Suspense>
            ),
          )
        )}
      </PhoneModal>
      {/* Browse Civitai opens over any page, Library included, from its link. */}
      {new URLSearchParams(location.search).has("civitai") && (
        <Suspense fallback={null}>
          <CivitaiBrowser />
        </Suspense>
      )}
    </AppShell>
  );
}
export function App() {
  return (
    <AccountGate>
      {/* Outside the workspace, which follows the URL, so the drafts don't render with each step. */}
      <GenerationProvider>
        <DialogKeyboard />
        <Workspace />
      </GenerationProvider>
    </AccountGate>
  );
}
