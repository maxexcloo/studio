import { Sections } from "./layer";
import { SETTINGS } from "./sections";

/** Settings: an account's own choices and records. */
export default function Settings() {
  return <Sections name="Settings" base="/settings" sections={SETTINGS} first="account" />;
}
