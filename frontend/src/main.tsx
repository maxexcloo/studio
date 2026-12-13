import "./theme/index.css";
import "./theme/presets";
import "./queries/events";
import { browserHistory, createRouter, useNavigate } from "@solidjs/router";
import { registerDelegatedContainer, render } from "@solidjs/web";
import { QueryClientProvider } from "@tanstack/solid-query";
import { lazy, onSettled } from "solid-js";

import { App } from "./features/shell/app";
import { warmStart } from "./features/shell/warm";
import { routeChange } from "./lib/back";
import { lockPageGestures } from "./lib/lock";
import { installedIos, trackKeyboard } from "./lib/viewport";
import { registerServiceWorker, reloadForChunk } from "./pwa/register";
import { queryClient } from "./queries/client";

const viewer = () => import("./features/viewer/viewer");
const Viewer = lazy(viewer);
const none = () => null;
/** The root and unknown addresses open Images. */
function ToImages() {
  const navigate = useNavigate();
  onSettled(() => navigate("/images", { replace: true }));
  return null;
}
const history = browserHistory();
const Router = createRouter({
  // In the installed iOS app every change replaces the entry, leaving the edge swipe no history to go back into.
  history: {
    ...history,
    set: (to) =>
      routeChange((replace) => history.set({ ...to, replace }), !!to.replace || installedIos),
  },
  routes: [
    { path: "/sign-in", component: lazy(() => import("./features/auth/sign-in")) },
    { path: "/library/:section?", component: lazy(() => import("./features/library/library")) },
    { path: "/settings/:section?", component: lazy(() => import("./features/settings/settings")) },
    { path: "/compare/dream/:id", component: lazy(() => import("./features/compare/dream")) },
    { path: "/compare/:id", component: lazy(() => import("./features/compare/compare")) },
    { path: ["/images/:id", "/videos/:id"], component: Viewer },
    { path: ["/create", "/create/:id"], component: none },
    { path: ["/images", "/videos", "/chat/:id?", "/dream/*rest"], component: none },
    { path: "/*rest", component: ToImages },
  ],
});

trackKeyboard();
lockPageGestures();
warmStart();
const root = document.getElementById("root")!;
render(
  () => (
    <QueryClientProvider client={queryClient}>
      <Router>{(props) => <App>{props.children}</App>}</Router>
    </QueryClientProvider>
  ),
  root,
);
// Portals register the body for clicks only when mounted in place, which a pending boundary on a cold
// load defers, leaving their buttons dead; registering it once covers every portal.
registerDelegatedContainer(document.body, root);
// Fetch the viewer chunk once the app is idle, so the first tap opens it at once.
setTimeout(viewer, 1500);
void registerServiceWorker();
// A route chunk a newer deploy removed fails to load; reloading picks up the new build.
window.addEventListener("vite:preloadError", (event) => {
  if (reloadForChunk()) event.preventDefault();
});
