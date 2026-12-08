import { ActionIcon, Group, TextInput, type TextInputProps } from "@mantine/core";
import { useMergedRef } from "@mantine/hooks";
import { ArrowLeft, Search } from "lucide-react";
import { type ReactNode, forwardRef, useRef } from "react";

import { iconSizes } from "../theme";
import { icons } from "./icons";

interface SearchInputProps extends Omit<TextInputProps, "rightSection"> {
  onClear: () => void;
  onClose?: () => void;
  endAction?: ReactNode;
}

/**
 * Search fields share one compact pill and explicit query clearing without altering selected
 * values.
 */
export const SearchInput = forwardRef<HTMLInputElement, SearchInputProps>(function SearchInput(
  { value, onClear, onClose, leftSection, endAction, ...props },
  forwardedRef,
) {
  const input = useRef<HTMLInputElement>(null);
  const ref = useMergedRef(input, forwardedRef);
  const hasQuery = String(value ?? "").length > 0;
  return (
    <TextInput
      placeholder="Search"
      size="sm"
      radius="xl"
      {...props}
      value={value}
      ref={ref}
      leftSection={
        onClose ? (
          <ActionIcon aria-label="Close Search" variant="subtle" color="gray" onClick={onClose}>
            <ArrowLeft />
          </ActionIcon>
        ) : (
          (leftSection ?? <Search size={iconSizes.md} />)
        )
      }
      leftSectionPointerEvents={onClose ? "all" : undefined}
      rightSection={
        hasQuery && (
          <Group gap={0} wrap="nowrap" justify="flex-end" w="100%" pe={endAction ? "xs" : 0}>
            <ActionIcon
              aria-label="Clear Search"
              variant="subtle"
              color="gray"
              size="md"
              onClick={() => {
                onClear();
                input.current?.focus();
              }}
            >
              <icons.clear size={iconSizes.md} />
            </ActionIcon>
            {endAction}
          </Group>
        )
      }
    />
  );
});
