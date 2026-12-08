import { AppShell, Button, FocusTrap, Group, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { type ReactNode, Suspense, useEffect } from "react";
import { Navigate, Route, Routes, useLocation, useNavigate } from "react-router";
import { onUpdateReady } from "studio-web/pwa";

import { AccountGate, useIsAdmin, usePlugin } from "./features/auth/AccountGate";
import { useRemembered } from "./features/auth/useRemembered";
import { GalleryPage } from "./features/gallery/GalleryPage";
import { viewerPathId } from "./features/gallery/viewerLink";
import { SettingsPage } from "./features/settings/lazySettings";
import { usePerformanceProbe } from "./features/settings/usePerformanceProbe";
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
const [ConnectRadiance] = lazyLoaded(() =>
  import("./features/settings/ConnectRadiance").then((m) => m.ConnectRadiance),
);
const [ChatPage] = lazyLoaded(() =>
  import("./features/chat/ChatPage").then((module) => module.ChatPage),
);
const [LibraryPage] = lazyLoaded(() =>
  import("./features/library/LibraryPage").then((module) => module.LibraryPage),
);
const [ComparePage] = lazyLoaded(() =>
  import("./features/compare/ComparePage").then((module) => module.ComparePage),
);
const [DreamPage] = lazyLoaded(() =>
  import("./features/dream/DreamPage").then((module) => module.DreamPage),
);
const [CivitaiBrowser] = lazyLoaded(() =>
  import("./features/civitai/CivitaiBrowser").then((module) => module.CivitaiBrowser),
);
const [RedditBrowser] = lazyLoaded(() =>
  import("./features/reddit/RedditBrowser").then((module) => module.RedditBrowser),
);
const noSections: Partial<Record<"library" | "settings", string>> = {};
function Workspace() {
  const { appearance } = useAppearance();
  const chat = usePlugin("chat");
  const civitai = usePlugin("civitai");
  const reddit = usePlugin("reddit");
  const compare = usePlugin("compare");
  const dream = usePlugin("dream");
  const location = useLocation();
  const navigate = useNavigate();
  const phone = usePhone();
  const params = new URLSearchParams(location.search);
  const overlay =
    location.pathname === "/library"
      ? "library"
      : location.pathname === "/settings"
        ? "settings"
        : null;
  // Library or Settings keeps showing where it was while it fades out.
  const panelLocation = useLastWhileClosing(overlay ? location : null) ?? location;
  const panel = panelLocation.pathname === "/library" ? "library" : "settings";
  const panelName = panel === "library" ? "Library" : "Settings";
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
  const background = location.state?.backgroundLocation || {
    pathname: "/images",
    search: "",
    hash: "",
  };
  const pageLocation = overlay ? background : location;
  const workspaceLocation = pageLocation;
  const mode = workspaceLocation.pathname;
  const gallery = /^\/(?:images|videos)(?:\/|$)/.test(mode);
  useEffect(() => onUpdateReady(showUpdate), []);
  usePerformanceProbe();
  // The viewer covers the header, which keeps its last render while the viewer steps.
  const header = useHeldWhile(
    <AppHeader mode={mode} />,
    !overlay && Boolean(viewerPathId(location.pathname)),
  );
  if (mode.startsWith("/dream") && !dream) return <Navigate to="/images" replace />;
  if (mode.startsWith("/chat") && !chat) return <Navigate to="/images" replace />;
  // Comparisons holds the Compare plugin's and Dream's.
  if (mode.startsWith("/compare") && !compare && !dream) return <Navigate to="/images" replace />;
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
          <Routes location={workspaceLocation}>
            <Route path="/images/:id?" element={<GalleryPage activeRouteKey={location.key} />} />
            <Route path="/videos/:id?" element={<GalleryPage activeRouteKey={location.key} />} />
            <Route
              path="/chat/:id?"
              element={
                <Suspense fallback={<LoadingState label="Loading Chat" view />}>
                  <ChatPage />
                </Suspense>
              }
            />
            <Route
              path="/compare/:kind?/:id"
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
        title={panelName}
        closeButtonProps={{
          "aria-label": `Close ${panelName}`,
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
      {/* Civitai and Reddit open over any page, Library included, from their links. */}
      {civitai && params.has("civitai") && (
        <Suspense fallback={null}>
          <CivitaiBrowser />
        </Suspense>
      )}
      {reddit && params.has("reddit") && (
        <Suspense fallback={null}>
          <RedditBrowser />
        </Suspense>
      )}
    </AppShell>
  );
}
/** A new Studio asks an administrator where Radiance runs. */
function FirstRun() {
  return useIsAdmin() ? (
    <Suspense fallback={null}>
      <ConnectRadiance />
    </Suspense>
  ) : null;
}

/** A newer build is running behind this page: the person reloads when ready. */
function showUpdate() {
  notifications.show({
    id: "update",
    autoClose: false,
    position: "top-right",
    role: "status",
    withCloseButton: false,
    message: (
      <Group gap="xs" wrap="nowrap">
        <Text size="sm">A new version of Studio is ready.</Text>
        <Button size="compact-sm" variant="subtle" onClick={() => location.reload()}>
          Update
        </Button>
      </Group>
    ),
  });
}

export function App() {
  return (
    <AccountGate>
      <DialogKeyboard />
      <Workspace />
      <FirstRun />
    </AccountGate>
  );
}
