import "@fontsource-variable/geist";
import "@mantine/core/styles.css";
import "@mantine/notifications/styles.css";
import "./theme/global.css";
import { createRoot } from "react-dom/client";
import {
  BrowserRouter,
  unstable_HistoryRouter as HistoryRouter,
  UNSAFE_createBrowserHistory,
} from "react-router";
import {
  StudioProvider,
  catalogue,
  createQueryClient,
  loadRegistry,
  queries,
  startSync,
} from "studio-web";
import { registerServiceWorker, reloadForChunk } from "studio-web/pwa";

import { App } from "./App";
import { AppearanceProvider } from "./ui/Appearance";
import { AppNotifications } from "./ui/AppNotifications";
import { iosStandalone, suppressEdgeSwipes } from "./ui/installedApp";
import { failure } from "./ui/notify";
import { installPopupClicks } from "./ui/popupClicks";
import { RootErrorBoundary } from "./ui/RootErrorBoundary";
import { singleEntry } from "./ui/singleEntry";

// Every failed action notifies once; aborted ones were meant.
const client = createQueryClient((error) => {
  if (error.name !== "AbortError") failure(error);
});
const sync = startSync(client);
// The account's enabled plugins load once it is known, so their event handlers keep their caches
// current. Signing in reloads the page, so a signed-out start loads them then.
void client
  .fetchQuery(queries.me())
  .then((me) => loadRegistry(catalogue, me.enabledPlugins ?? []))
  .then(sync.setRegistry, () => {});
void registerServiceWorker();
// A route chunk a newer deploy removed fails to load; reloading picks up the new build.
window.addEventListener("vite:preloadError", (event) => {
  if (reloadForChunk()) event.preventDefault();
});
suppressEdgeSwipes();
installPopupClicks();
// The gallery places its own scroll when the viewer closes through Back; iOS Safari's restoration
// of the opening position would land afterwards and override it.
history.scrollRestoration = "manual";
// Only iOS's installed app lacks a system Back that closes viewers and dialogs through history.
const routerHistory = iosStandalone ? UNSAFE_createBrowserHistory({ v5Compat: true }) : null;
if (routerHistory) singleEntry(routerHistory);
const app = <App />;
createRoot(document.getElementById("root")!).render(
  <StudioProvider client={client} sync={sync}>
    <AppearanceProvider>
      {/* Inside the theme, so its fallback can render. */}
      <RootErrorBoundary>
        {/* Stream updates must not keep declarative route changes in a pending transition. */}
        {routerHistory ? (
          <HistoryRouter history={routerHistory} useTransitions={false}>
            {app}
          </HistoryRouter>
        ) : (
          <BrowserRouter useTransitions={false}>{app}</BrowserRouter>
        )}
      </RootErrorBoundary>
      <AppNotifications />
    </AppearanceProvider>
  </StudioProvider>,
);
