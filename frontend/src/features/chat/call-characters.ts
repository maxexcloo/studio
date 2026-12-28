import { flush } from "solid-js";

import { queries } from "../../data/core";
import { queryClient } from "../../queries/client";
import { fetchItem } from "../../queries/media";
import { pickCharacter } from "../composer/reference-characters";
import { callCharacters } from "./call";

/**
 * Puts a generate call's characters in the draft opened from it, as the call's own words and
 * pictures leave out what Studio added for them: those its result shows, else those it names.
 */
export async function takeCharacters(json: string | undefined, result?: number) {
  const item = result && (await fetchItem(result));
  const named = callCharacters(json);
  const saved = (await queryClient.fetchQuery(queries.characters())) ?? [];
  flush();
  for (const c of saved)
    if (item ? item.characters?.includes(c.id) : named.includes(c.name.toLowerCase()))
      pickCharacter(c, true);
}
