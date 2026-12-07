import { useDebouncedValue } from "@mantine/hooks";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useState } from "react";
import { civitaiQueries } from "studio-web/civitai";

import { compareNames } from "../../ui/compareNames";
import { FilterChoices, FilterPopover } from "../../ui/FilterChoices";
import { SearchInput } from "../../ui/SearchInput";
import { useAccount } from "../auth/AccountGate";
import {
  type CivitaiSearch,
  civitaiFilterCount,
  civitaiModelTypes,
  civitaiRatings,
  civitaiSearch,
  maxCivitaiBaseModels,
} from "./civitai";

/** A text filter that applies once typing pauses or on Enter. */
function ListingSearch({
  label,
  placeholder,
  maxLength,
  value,
  onChange,
}: {
  label: string;
  placeholder: string;
  maxLength: number;
  value: string;
  onChange: (value: string) => void;
}) {
  const [text, setText] = useState(value);
  const [previous, setPrevious] = useState(value);
  if (value !== previous) {
    setPrevious(value);
    if (value !== text.trim()) setText(value);
  }
  const [typed] = useDebouncedValue(text.trim(), 500);
  useEffect(() => {
    if (typed === text.trim() && typed !== value) onChange(typed);
  }, [typed, text, value, onChange]);
  return (
    <SearchInput
      label={label}
      aria-label={label}
      placeholder={placeholder}
      size="xs"
      value={text}
      maxLength={maxLength}
      onChange={(event) => setText(event.currentTarget.value)}
      onClear={() => {
        setText("");
        onChange("");
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") onChange(text.trim());
      }}
    />
  );
}

/**
 * Filter Civitai: base models, the version a listing is of, ratings the account may see, a tag
 * (typed for models, chosen from a media item's tags for media) and model types, each as chips. Clearing keeps the search, sort, period and creator.
 */
export function CivitaiFilters({
  search,
  onPage,
}: {
  search: CivitaiSearch;
  onPage: (page: CivitaiSearch) => void;
}) {
  // Studio shows accounts without uncensored access PG and PG-13 only.
  const uncensored = useAccount().data?.access.features?.uncensoredModels === true;
  const baseModels = useQuery(civitaiQueries.enums()).data?.baseModels ?? [];
  const change = (patch: Partial<CivitaiSearch>) => onPage({ ...search, ...patch });
  const baseModelOptions = [...new Set([...baseModels, ...search.baseModels])].sort(compareNames);
  const filters: ReactNode[] = [
    baseModelOptions.length > 0 && (
      <FilterChoices
        key="base"
        label="Base Model"
        multiple
        searchable
        choiceLimit={maxCivitaiBaseModels}
        data={baseModelOptions}
        value={search.baseModels}
        onChange={(baseModels) => change({ baseModels })}
      />
    ),
    search.modelVersionId && (
      <FilterChoices
        key="version"
        label="Model Version"
        data={[String(search.modelVersionId)]}
        value={String(search.modelVersionId)}
        onChange={(version) => change({ modelVersionId: version ? Number(version) : undefined })}
      />
    ),
    <FilterChoices
      key="rating"
      label="Rating"
      multiple
      data={uncensored ? civitaiRatings : civitaiRatings.slice(0, 2)}
      value={search.ratings}
      onChange={(ratings) => change({ ratings })}
    />,
    search.view === "models" ? (
      <ListingSearch
        key="tag"
        label="Search Tags"
        placeholder="Tag name"
        value={search.tag}
        maxLength={60}
        onChange={(tag) => change({ tag })}
      />
    ) : (
      search.tagId && (
        <FilterChoices
          key="tag"
          label="Tag"
          data={[{ value: String(search.tagId), label: search.tag || `Tag ${search.tagId}` }]}
          value={String(search.tagId)}
          onChange={(tag) => !tag && change({ tag: "", tagId: undefined })}
        />
      )
    ),
    search.view === "models" && (
      <FilterChoices
        key="types"
        label="Type"
        multiple
        data={civitaiModelTypes}
        value={search.types}
        onChange={(types) => change({ types })}
      />
    ),
  ].filter(Boolean);
  return (
    <FilterPopover
      label="Filter Civitai"
      count={civitaiFilterCount(search)}
      onClear={() =>
        onPage(
          civitaiSearch(search.view, {
            query: search.query,
            sort: search.sort,
            period: search.period,
            username: search.username,
          }),
        )
      }
    >
      {filters}
    </FilterPopover>
  );
}
