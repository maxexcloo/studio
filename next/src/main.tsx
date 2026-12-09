import "./theme/index.css";
import "./theme/presets";
import "./queries/media";
import "./queries/jobs";
import { browserHistory, createRouter } from "@solidjs/router";
import { render } from "@solidjs/web";
import { QueryClientProvider } from "@tanstack/solid-query";
import { lazy } from "solid-js";

import { App } from "./features/shell/app";
import { trackKeyboard } from "./lib/viewport";
import { queryClient } from "./queries/client";

const viewer = () => import("./features/viewer/viewer");
const Viewer = lazy(viewer);
const none = () => null;
const Router = createRouter({
  base: "/next",
  history: browserHistory(),
  routes: [
    { path: "/sign-in", component: lazy(() => import("./features/auth/sign-in")) },
    { path: "/share/:token", component: lazy(() => import("./features/share/share")) },
    { path: "/library/:section?", component: lazy(() => import("./features/library/library")) },
    { path: "/settings/:section?", component: lazy(() => import("./features/settings/settings")) },
    { path: "/compare/:id", component: lazy(() => import("./features/compare/compare")) },
    { path: ["/images/:id", "/videos/:id"], component: Viewer },
    { path: ["/create", "/create/:id"], component: none },
    { path: "/*rest", component: none },
  ],
});

trackKeyboard();
render(
  () => (
    <QueryClientProvider client={queryClient}>
      <Router>{(props) => <App>{props.children}</App>}</Router>
    </QueryClientProvider>
  ),
  document.getElementById("root")!,
);
// Fetch the viewer chunk once the app is idle, so the first tap opens it at once.
setTimeout(viewer, 1500);
