import { Button, Divider, Menu, Text } from "@mantine/core";
import { X } from "lucide-react";

import { iconSizes, menuWidth } from "../../theme";
import { ActionBarGroups, ActionBarRow } from "../../ui/ActionBar";
import { ActionMenuItems, useActionMenuBounds } from "../../ui/ActionMenu";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { SelectAll } from "../../ui/SelectAll";
import { useLastWhileClosing } from "../../ui/useLastWhileClosing";
import { usePhone } from "../../ui/usePhone";
import { useSurfaceKeys } from "../../ui/useSurfaceKeys";
import { namedItemActions } from "./itemActions";
import { NameDialog } from "./NameDialog";
import type { GallerySelection } from "./useGallerySelection";
import { useSelectionActions } from "./useSelectionActions";

import classes from "./GallerySelectionBar.module.css";

const itemsLabel = (count: number) => (count === 1 ? "1 Item" : `${count} Items`);

/**
 * The selection bar under the toolbar: the count and quick selects, then the selection's actions.
 * The same actions show as a context menu at `menu` (right-click or Shift+F10).
 */
export function GallerySelectionBar({
  selection,
  trash,
  menu,
  onMenuClose,
}: {
  selection: GallerySelection;
  trash: boolean;
  menu: { x: number; y: number } | null;
  onMenuClose: () => void;
}) {
  const phone = usePhone();
  const menuBounds = useActionMenuBounds(menu !== null);
  // The menu stays where it opened while it fades out.
  const menuAt = useLastWhileClosing(menu);
  const actions = useSelectionActions(selection, trash);
  const quickBusy = actions.busy || selection.pending !== null;
  useSurfaceKeys(null, {
    enabled: !actions.confirming && !actions.busy,
    onEscape: (event) => {
      event.preventDefault();
      selection.end();
    },
    onKey: (event) => {
      if ((event.key === "Delete" || event.key === "Backspace") && actions.deletable) {
        event.preventDefault();
        actions.askDelete();
      }
    },
  });
  const count = selection.selected.size;
  return (
    <>
      <ActionBarRow className={classes.header} aria-label="Gallery Selection">
        <Text size="sm" fw={500} role="status" className={classes.count}>
          {count} Selected
        </Text>
        <Divider orientation="vertical" className={classes.divider} />
        <div role="group" aria-label="Quick Select" className={classes.quick}>
          <SelectAll
            disabled={quickBusy || selection.all}
            onClick={() => void selection.quick("all")}
          />
          {!trash && (
            <Button
              size="compact-sm"
              variant="subtle"
              color="gray"
              disabled={quickBusy || !selection.failed}
              onClick={() => void selection.quick("failed")}
            >
              Failed
            </Button>
          )}
          <Button
            size="compact-sm"
            variant="subtle"
            color="gray"
            disabled={actions.busy || !count}
            onClick={selection.clear}
          >
            None
          </Button>
        </div>
        <div role="group" aria-label="Selected Item Actions" className={classes.actions}>
          <ActionBarGroups
            groups={actions.groups}
            labelled={namedItemActions}
            stacked={phone}
            scroll={phone}
            menuPosition="bottom-end"
          />
        </div>
      </ActionBarRow>
      <Menu
        {...menuBounds}
        opened={menu !== null}
        onChange={(opened) => !opened && onMenuClose()}
        width={menuWidth}
      >
        <Menu.Target>
          <div
            aria-hidden
            style={{ position: "fixed", left: menuAt?.x, top: menuAt?.y, width: 0, height: 0 }}
          />
        </Menu.Target>
        <Menu.Dropdown aria-label="Selection Actions">
          {menuAt && (
            <ActionMenuItems
              groups={actions.groups}
              leading={
                <>
                  <Menu.Item leftSection={<X size={iconSizes.md} />} onClick={selection.end}>
                    Exit Selection
                  </Menu.Item>
                  <Menu.Divider />
                </>
              }
            />
          )}
        </Menu.Dropdown>
      </Menu>
      <ConfirmDialog
        opened={actions.confirming !== null}
        title={actions.confirming === "purge" ? "Delete Permanently" : "Delete"}
        action="Delete"
        pending={actions.busy}
        onConfirm={actions.confirm}
        onClose={actions.closeConfirm}
      >
        {actions.confirming === "purge"
          ? `Delete ${itemsLabel(actions.deletable)} and their files? This can't be undone.`
          : `Move ${itemsLabel(actions.deletable)} to Trash? You can restore items from Trash.`}
      </ConfirmDialog>
      <NameDialog
        key={String(actions.naming.opened)}
        opened={actions.naming.opened}
        title="New Collection"
        noun="collection"
        action="Create"
        initial=""
        pending={actions.naming.pending}
        error={actions.naming.error}
        taken={actions.naming.taken}
        onSave={actions.naming.create}
        onClose={actions.naming.close}
      />
      {actions.person}
    </>
  );
}
