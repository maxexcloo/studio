import { useLibraryItems } from "../../queries/library";
import { FilterFacets, FilterPopup, type FilterFacet } from "../../ui/filter-popup";
import { ALL, KINDS, PERIODS } from "./civitai-options";

const ANY_PERIOD = "All Time",
  ANY_TYPE = "All Types";

/** Civitai's lesser filters, period, type and base model, behind one Filters button; Any is each one's default. */
export function CivitaiFilters(props: {
  models: boolean;
  bases: string[];
  period: string;
  type: string;
  base: string;
  onPeriod: (v: string) => void;
  onType: (v: string) => void;
  onBase: (v: string) => void;
}) {
  const facet = (
    title: string,
    any: string,
    value: string,
    options: string[],
    onChange: (v: string) => void,
  ): FilterFacet => ({
    title,
    value: value === any ? "" : value,
    options: options.filter((o) => o !== any).map((o) => ({ value: o, label: o })),
    onChange: (v) => onChange(v || any),
  });
  const library = useLibraryItems(() => "models");
  // Bases Library already has models for come first, then the rest, each A–Z.
  const bases = () => {
    const have = new Set((library.isSuccess ? library.data : []).map((m) => m.source?.baseModel));
    return props.bases.toSorted(
      (a, b) => Number(have.has(b)) - Number(have.has(a)) || a.localeCompare(b),
    );
  };
  const facets = () => [
    facet("Period", ANY_PERIOD, props.period, Object.keys(PERIODS), props.onPeriod),
    ...(props.models
      ? [facet("Type", ANY_TYPE, props.type, Object.keys(KINDS), props.onType)]
      : []),
    facet("Base Model", ALL, props.base, bases(), props.onBase),
  ];
  const active = () => facets().filter((f) => f.value).length;
  return (
    <FilterPopup active={active()}>
      <FilterFacets facets={facets()} />
    </FilterPopup>
  );
}
