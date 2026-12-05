// Settings › Taste and Learnt From Your Ratings, while the Taste plugin is on. Settings loads only
// from the pushed chunk, so the pages join it rather than splitting into chunks of their own.
import { createElement } from "react";

import type { Page } from "./pages";
import LearntPage from "./taste/LearntPage";
import TastePage from "./taste/TastePage";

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
