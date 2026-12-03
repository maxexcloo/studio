// Settings first (.env), so STUDIO_DATA_DIR is read as configured.
import "../env.js";
import { currentDataDir } from "./data-root.ts";

export { currentDataDir, projectRoot } from "./data-root.ts";

/** Studio's runtime data folder (STUDIO_DATA_DIR), as configured when Studio starts. */
export const dataDir = currentDataDir();

/** The short commit the image was built from (Dockerfile); "" outside an image. */
export const appVersion = (process.env.STUDIO_COMMIT ?? "").slice(0, 7);
export const releaseVersion = process.env.STUDIO_RELEASE_VERSION ?? "";
