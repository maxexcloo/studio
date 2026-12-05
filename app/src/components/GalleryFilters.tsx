// Gallery › Filters: every filter at once, with how many items each facet value has in the view.
import { filterOf, useFacets } from "@/data/gallery";
import { useMe } from "@/data/settings";
import { galleryStore } from "@/state/gallery";
import { FormView } from "@/ui/Form";
import { Header } from "@/ui/Header";
import { Screen } from "@/ui/Screen";

import { filterSections } from "./galleryFilters";

export default function GalleryFilters() {
  const state = galleryStore.useValue();
  const facets = useFacets(filterOf(state), true);
  const compare = useMe().data?.enabledPlugins?.includes("compare") ?? false;
  return (
    <Screen below grouped>
      <Header title="Filters" />
      <FormView sections={filterSections(state, facets.data, compare)} />
    </Screen>
  );
}
