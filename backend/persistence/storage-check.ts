/**
 * Imported by backend/index.ts before any store loads, so Studio refuses to start on a data folder
 * migrate-runtime has not brought current. migrate-runtime itself never imports it.
 */
import { currentDataDir } from "./data-dir.ts";
import { assertCurrentStorage } from "./runtime.ts";

assertCurrentStorage(currentDataDir());
