import "./theme/index.css";
import "./theme/presets";
import "./queries/events";
import { browserHistory, createRouter, useNavigate } from "@solidjs/router";
import { registerDelegatedContainer, render } from "@solidjs/web";
import { QueryClientProvider } from "@tanstack/solid-query";
import { type Component, lazy, Loading, onSettled } from "solid-js";

import { App } from "./features/shell/app";
import { PLUGINS } from "./features/shell/plugins";
import { screens } from "./features/shell/preload";
import { warmStart } from "./features/shell/warm";
import { routeChange } from "./lib/back";
import { loadHost } from "./lib/host";
import { hosted, ios, trackKeyboard } from "./lib/viewport";
import { registerServiceWorker } from "./pwa/register";
import { queryClient } from "./queries/client";
import { meQuery } from "./queries/settings";

const none = () => null;
/** The root and unknown addresses open Images. */
function ToImages() {
  const navigate = useNavigate();
  onSettled(() => navigate("/images", { replace: true }));
  return null;
}
/**
 * A lazy screen in a boundary of its own: the navigation settles, and the router writes its history
 * entry, at once rather than once the code lands, so Back meanwhile returns to where it was opened.
 */
const own = (Screen: Component) => (props: object) => (
  <Loading fallback={null}>
    <Screen {...props} />
  </Loading>
);
const history = browserHistory();
const Router = createRouter({
  history: { ...history, set: (to) => routeChange(to, history.set) },
  routes: [
    { path: "/sign-in", component: own(lazy(() => import("./features/auth/sign-in"))) },
    { path: "/setup/:step?", component: own(lazy(() => import("./features/setup/setup"))) },
    { path: "/administration/:section?", component: own(screens.administration) },
    { path: "/dream-settings/:section?", component: own(screens.dreamScreen) },
    // Settings sends Library's old addresses on.
    { path: ["/settings/:section?", "/library/:section?"], component: own(screens.settings) },
    { path: "/compare/:id", component: own(PLUGINS.compare.screen) },
    { path: "/storyboard/:id?", component: own(PLUGINS.storyboard.screen) },
    { path: ["/images/:id", "/videos/:id", "/audio/:id"], component: own(screens.viewer) },
    { path: ["/create", "/create/:id"], component: none },
    {
      path: ["/images", "/videos", "/audio", "/chat/:id?", "/iterate/:id?", "/dream/*rest"],
      component: none,
    },
    // Reddit and Civitai open over a page (`features/shell/app.tsx`), which takes this address's place.
    { path: ["/browse/reddit/*rest", "/browse/civitai/*rest"], component: none },
    { path: "/*rest", component: ToImages },
  ],
});

trackKeyboard();
if (ios) {
  void import("./lib/status-tap-ios").then((m) => m.statusTapToTop());
  // iOS ignores `user-scalable=no`, so cancel page pinch gestures directly.
  for (const type of ["gesturestart", "gesturechange"]) {
    document.addEventListener(type, (e) => e.preventDefault());
  }
}
// A file dropped where nothing takes it would open in place of Studio.
for (const type of ["dragover", "drop"] as const) {
  window.addEventListener(type, (e) => {
    if (e.defaultPrevented || !e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "none";
  });
}
warmStart();
const root = document.getElementById("root")!;
const start = () => {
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
};
if (hosted) void loadHost().then(start);
else start();
void registerServiceWorker(() =>
  queryClient.fetchQuery(meQuery).then(
    (me) => !!me.enabledPlugins?.includes("push"),
    () => false,
  ),
);
