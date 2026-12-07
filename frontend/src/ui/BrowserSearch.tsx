import { Box, Button } from "@mantine/core";

import { SearchInput } from "./SearchInput";

export type BrowserSearchProps = {
  label: string;
  value: string;
  onChange: (value: string) => void;
  provider: { label: string; onSearch: () => void; submitOnEnter?: boolean };
};

/**
 * A browser's search field. One that Enter submits searches the site; one that filters what is
 * loaded as it types offers the site's search as a button.
 */
export function BrowserSearch({
  search,
  phone,
  autoFocus,
  onDone,
}: {
  search: BrowserSearchProps;
  phone: boolean;
  autoFocus: boolean;
  /** Closes a phone's search field. */
  onDone: () => void;
}) {
  const submit = () => {
    if (!search.value.trim()) return;
    search.provider.onSearch();
    onDone();
  };
  const button = search.value.trim() && !search.provider.submitOnEnter;
  return (
    <Box
      component="form"
      role="search"
      flex={1}
      miw={0}
      maw={phone ? undefined : 360}
      onSubmit={(event) => {
        event.preventDefault();
        if (search.provider.submitOnEnter) submit();
        else if (phone) onDone();
        else event.currentTarget.querySelector("input")?.blur();
      }}
    >
      <SearchInput
        aria-label={search.label}
        placeholder={search.label}
        enterKeyHint={search.provider.submitOnEnter ? "search" : "done"}
        autoFocus={autoFocus}
        value={search.value}
        onChange={(event) => search.onChange(event.currentTarget.value)}
        onClear={() => search.onChange("")}
        onClose={phone ? onDone : undefined}
        rightSectionWidth={button ? 132 : undefined}
        endAction={
          button && (
            <Button type="button" size="compact-xs" variant="subtle" onClick={submit}>
              {search.provider.label}
            </Button>
          )
        }
        data-mantine-stop-propagation
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          if (phone) onDone();
          else event.currentTarget.blur();
        }}
      />
    </Box>
  );
}
