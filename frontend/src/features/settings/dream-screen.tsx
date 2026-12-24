import { hasPlugin, useMe } from "../../queries/settings";
import { Sections } from "./layer";
import { DREAM } from "./sections";

/** Dream: the account's Dream records and its Taste; with Dream off it holds Taste alone, under that name. */
export default function DreamScreen() {
  const me = useMe();
  return (
    <Sections
      name={hasPlugin(me, "dream") ? "Dream" : "Taste"}
      base="/dream-settings"
      sections={DREAM}
      first="projects"
    />
  );
}
