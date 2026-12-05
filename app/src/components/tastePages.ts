// Settings › Taste and Learnt From Your Ratings, while the Taste plugin is on. Each body loads
// when its page first opens.
import { createElement, lazy } from "react";

import type { Page } from "./pages";

const TastePage = lazy(() => import("./taste/TastePage"));
const LearntPage = lazy(() => import("./taste/LearntPage"));

export const tastePages = (plugins: readonly string[] | null | undefined): Page[] =>
  plugins?.includes("taste")
    ? [
        {
          body: createElement(TastePage),
          group: "Personal",
          icon: "like",
          id: "taste",
          title: "Taste",
        },
        {
          body: createElement(LearntPage),
          group: "Personal",
          icon: "history",
          id: "learnt",
          title: "Learnt From Your Ratings",
        },
      ]
    : [];
