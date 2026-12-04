import { lazy, Suspense } from "react";
import { RouterProvider } from "react-aria-components";

import { Spaces } from "@/core";
import { concepts } from "@/flows/registry";
import { DebugOverlay } from "@/gesture/DebugOverlay";
import { navigate, State } from "@/kit";
import { useRoute } from "@/platform/router";
import { plugins } from "@/plugins/enabled";

import prototype from "./prototype";
import { Recover } from "./Recover";

const ComparePage = lazy(() => import("./ComparePage"));
const ConceptsPage = lazy(() => import("./ConceptsPage"));
const KitPage = lazy(() => import("./KitPage"));
// Toasts load with the first page that can raise one, keeping them out of the startup bundle.
const ToastRegion = lazy(() =>
  import("@/kit/Toast").then(({ ToastRegion }) => ({ default: ToastRegion })),
);
const conceptPages = new Map(
  concepts.map((concept) => {
    const Concept = lazy(concept.load);
    return [concept.path, <Concept key={concept.path} />];
  }),
);

const loading = (
  <State description="Loading this page for the first time." kind="loading" title="Opening" />
);

function Page() {
  const { path } = useRoute();
  if (path === "/") return <ConceptsPage />;
  if (path === "/spaces") return <Spaces initial="imagine" plugins={[...plugins, prototype]} />;
  if (path === "/kit") return <KitPage />;
  if (path === "/compare") return <ComparePage />;
  return (
    conceptPages.get(path) ?? (
      <State
        description={`Nothing lives at ${path}. Open the concepts list instead.`}
        kind="empty"
        title="Not Found"
      />
    )
  );
}

export function App() {
  return (
    <RouterProvider navigate={navigate}>
      <Recover>
        <Suspense fallback={loading}>
          <Page />
        </Suspense>
      </Recover>
      <Suspense>
        <ToastRegion />
      </Suspense>
      <DebugOverlay />
    </RouterProvider>
  );
}
