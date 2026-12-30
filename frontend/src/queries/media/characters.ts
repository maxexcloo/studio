// Saved characters: people kept the same across runs.
import { useQuery } from "@tanstack/solid-query";

import { queries } from "../../data/cache/queries";

export const useCharacters = () => useQuery(() => queries.characters());
