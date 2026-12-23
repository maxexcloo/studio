// What the tour's seed step and its screens share.
import { readFileSync } from "node:fs";

/** Where the tour keeps its seed and screenshots, beside the builds and out of Git. */
export const TOUR_DIR = "../.studio-ci/tour";

/** What the seed step made for the tour to open. */
export interface TourSeed {
  audio: number;
  chat: string;
  comparison: number;
  video: number;
}

export const tourSeed = () => JSON.parse(readFileSync(`${TOUR_DIR}/seed.json`, "utf8")) as TourSeed;
