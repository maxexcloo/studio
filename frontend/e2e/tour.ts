// What the tour's seed step and its screens share.
import { readFileSync } from "node:fs";

/** Where the tour keeps its seed and screenshots, beside the builds and out of Git. */
export const TOUR_DIR = "../.studio-ci/tour";

/** What the seed step made for the tour to open. */
export interface TourSeed {
  audio: number;
  /** The picture Dream's card shows. */
  card: number;
  chat: string;
  comparison: number;
  /** The picture the viewer opens on. */
  image: number;
  /** The highest seeded media ID; screens that don't generate filter out later temporary items. */
  lastMedia: number;
  video: number;
}

export const tourSeed = () => JSON.parse(readFileSync(`${TOUR_DIR}/seed.json`, "utf8")) as TourSeed;
