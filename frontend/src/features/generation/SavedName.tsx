import {
  ActionIcon,
  Combobox,
  Group,
  InputBase,
  Menu,
  ScrollArea,
  Stack,
  Text,
  VisuallyHidden,
  useCombobox,
} from "@mantine/core";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { iconSizes, menuWidth } from "../../theme";
import { compareNames } from "../../ui/compareNames";
import { formatDateTime } from "../../ui/dates";
import { icons } from "../../ui/icons";
import { ChosenMark } from "../../ui/NameWithFlags";
import { PopupTooltip } from "../../ui/PopupTooltip";
import { useFlash } from "../../ui/useFlash";
import { ReplaceConfirm } from "./ReplaceConfirm";

import classes from "./Picker.module.css";

interface SavedItem {
  id: string;
  name: string;
  /** When it was saved; older records without one sort by their place in the list. */
  savedAt?: string;
  /** A note under the name, such as where an older record came from. */
  detail?: string;
}

/** Names a saved record and announces successful changes. */
export function useNaming() {
  const [naming, setNaming] = useState<"rename" | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const [saved, flashSaved] = useFlash();
  /** Focuses the name field to rename the current record. */
  const name = useCallback((mode: "rename" | null) => {
    setNaming(mode);
    if (mode) setTimeout(() => field.current?.focus());
  }, []);
  return useMemo(
    () => ({ naming, name, field, saved, flashSaved }),
    [naming, name, saved, flashSaved],
  );
}
type Naming = ReturnType<typeof useNaming>;
/** A failed save shows the shared mutation notification; the field just stays as it is. */
const ignore = () => {};

/**
 * A saved record's name as a combobox, for a popup heading's `name`: it shows the current record's
 * name, or Unsaved. Its list loads a saved record, asking first, under the heading, where
 * `replaces` says what it would replace; typing searches the list or names the draft to save it as
 * new or rename the current record. Names stay unique; duplicates from before show when each was
 * saved. The current record can be updated from the list. Its menu holds `menu` (such as what
 * a preset saves), then Rename and Delete.
 */
export function SavedName<T extends SavedItem>({
  noun,
  naming,
  records,
  current,
  edited,
  canSave,
  replaces,
  menu,
  onLoad,
  onSave,
  onUpdate,
  onRename,
  onDelete,
}: {
  noun: string;
  naming: Naming;
  records: T[];
  current?: T;
  edited: boolean;
  /** Whether the draft holds anything to save, and the saved records have loaded. */
  canSave: boolean;
  /** What loading `record` asks first, or nothing when the draft has nothing unsaved. */
  replaces: (record: T) => string | undefined;
  menu?: ReactNode;
  onLoad: (record: T) => void;
  onSave: (name: string) => Promise<unknown>;
  onUpdate: (record: T) => Promise<unknown>;
  onRename: (record: T, name: string) => Promise<unknown>;
  onDelete: (record: T) => void;
}) {
  // What is typed; null shows the current record's name.
  const [text, setText] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<{ record: T; message: string }>();
  const combobox = useCombobox({
    onDropdownClose: () => {
      combobox.resetSelectedOption();
      setText(null);
      naming.name(null);
    },
  });
  const mode = naming.naming;
  const typed = (text ?? "").trim();
  const key = (name: string) => name.toLocaleLowerCase();
  const taken = records.some((record) => key(record.name) === key(typed));
  const matches = mode
    ? []
    : records
        .filter((record) => text === null || key(record.name).includes(key(typed)))
        .sort((a, b) => compareNames(a.name, b.name));
  const actions: { value: string; label: string }[] = [];
  if (current && edited && canSave && !typed && !mode)
    actions.push({ value: "\0update", label: `Update ${noun}` });
  if (typed && !taken) {
    if (!mode && canSave)
      actions.push({ value: "\0save", label: `Save as New ${noun} “${typed}”` });
    if (current) actions.push({ value: "\0rename", label: `Rename to “${typed}”` });
  }
  const empty = mode
    ? typed
      ? "Name in use."
      : "Type a name."
    : records.length
      ? "No matches."
      : `No saved ${noun.toLowerCase()}s.`;
  const shared = (name: string) => records.filter((record) => record.name === name).length > 1;
  const selectFirstOption = combobox.selectFirstOption;
  useEffect(() => {
    if (text !== null) selectFirstOption();
  }, [text, selectFirstOption]);
  const submit = async (value: string) => {
    combobox.closeDropdown();
    if (value === "\0update") {
      if (current) await onUpdate(current).then(() => naming.flashSaved(true), ignore);
      return;
    }
    if (value === "\0save") {
      await onSave(typed).then(() => naming.flashSaved(true), ignore);
      return;
    }
    if (value === "\0rename") {
      if (current) await onRename(current, typed).then(() => naming.flashSaved(true), ignore);
      return;
    }
    const record = records.find((item) => item.id === value);
    // Choosing the current record again restores it, once the draft has changed.
    if (!record || (record === current && !edited)) return;
    const message = replaces(record);
    if (message) setConfirming({ record, message });
    else onLoad(record);
  };
  return (
    <>
      <Group gap="xs" wrap="nowrap" flex="1 1 0" miw={0}>
        {/* The list outgrows the field, which shares its heading's row. */}
        <Combobox
          store={combobox}
          withinPortal={false}
          width={menuWidth}
          position="bottom-start"
          onOptionSubmit={submit}
        >
          <Combobox.Target withExpandedAttribute>
            <InputBase
              ref={naming.field}
              size="sm"
              flex={1}
              miw={0}
              classNames={{ input: classes.nameInput }}
              aria-label={`${noun} Name`}
              placeholder={`Unsaved ${noun}`}
              value={text ?? current?.name ?? ""}
              data-mantine-stop-propagation
              rightSection={<Combobox.Chevron />}
              rightSectionPointerEvents="none"
              onClick={() => combobox.openDropdown()}
              onFocus={(event) => {
                event.currentTarget.select();
                if (mode) combobox.openDropdown();
              }}
              onBlur={() => combobox.closeDropdown()}
              onChange={(event) => {
                setText(event.currentTarget.value);
                combobox.openDropdown();
              }}
            />
          </Combobox.Target>
          <Combobox.Dropdown>
            <Combobox.Options aria-label={`Saved ${noun}s`}>
              <ScrollArea.Autosize mah={240}>
                {matches.map((record) => (
                  <Combobox.Option
                    key={record.id}
                    value={record.id}
                    active={record === current}
                    aria-label={record.name}
                  >
                    <Group gap="xs" wrap="nowrap" justify="space-between">
                      <Stack gap={0} miw={0}>
                        <Text size="sm" truncate>
                          {record.name}
                        </Text>
                        <Text size="xs" c="dimmed" truncate>
                          {[
                            record.detail,
                            shared(record.name) &&
                              (record.savedAt
                                ? `Saved ${formatDateTime(record.savedAt)}`
                                : "Saved Earlier"),
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </Text>
                      </Stack>
                      <ChosenMark chosen={record === current} />
                    </Group>
                  </Combobox.Option>
                ))}
                {actions.map((action) => (
                  <Combobox.Option key={action.value} value={action.value}>
                    <Text size="sm">{action.label}</Text>
                  </Combobox.Option>
                ))}
                {!matches.length && !actions.length && <Combobox.Empty>{empty}</Combobox.Empty>}
              </ScrollArea.Autosize>
            </Combobox.Options>
          </Combobox.Dropdown>
        </Combobox>
        <VisuallyHidden role="status">{naming.saved ? "Saved" : ""}</VisuallyHidden>
        <Menu position="bottom-end" width={menuWidth} withinPortal={false} returnFocus={false}>
          <PopupTooltip label={`Actions for ${noun}`}>
            <Menu.Target>
              <ActionIcon variant="subtle" color="gray" aria-label={`Actions for ${noun}`}>
                <icons.more />
              </ActionIcon>
            </Menu.Target>
          </PopupTooltip>
          <Menu.Dropdown>
            {menu && (
              <>
                {menu}
                <Menu.Divider />
              </>
            )}
            <Menu.Item
              leftSection={<icons.rename size={iconSizes.md} />}
              disabled={!current}
              onClick={() => naming.name("rename")}
            >
              Rename
            </Menu.Item>
            <Menu.Divider />
            <Menu.Item
              color="red"
              leftSection={<icons.delete size={iconSizes.md} />}
              disabled={!current}
              onClick={() => current && onDelete(current)}
            >
              Delete
            </Menu.Item>
          </Menu.Dropdown>
        </Menu>
      </Group>
      {confirming && (
        <ReplaceConfirm
          message={confirming.message}
          onCancel={() => setConfirming(undefined)}
          onReplace={() => {
            setConfirming(undefined);
            onLoad(confirming.record);
          }}
        />
      )}
    </>
  );
}
