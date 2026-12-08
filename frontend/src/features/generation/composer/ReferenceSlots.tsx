import {
  ActionIcon,
  Badge,
  Group,
  Image,
  Menu,
  Text,
  Tooltip,
  UnstyledButton,
} from "@mantine/core";
import { ArrowLeft, ArrowRight, GripVertical } from "lucide-react";
import { type DragEvent, useState } from "react";

import { iconSizes, menuWidth } from "../../../theme";
import { contextMenuHandlers } from "../../../ui/contextMenu";
import { icons } from "../../../ui/icons";
import { dragPicture } from "../PickerTile";
import type { Reference, ReferenceRole } from "./draft";
import { galleryReferenceType } from "./referenceInput";
import { mediaThumb, referenceName } from "./referenceMedia";
import type { Slot } from "./slots";

import tileClasses from "../../gallery/MediaTileActions.module.css";
import pickerClasses from "../Picker.module.css";
import classes from "./ReferenceSlots.module.css";

/** A placed reference dragged onto another cell moves there. */
export const referenceCellType = "application/x-studio-reference-cell";
const accepted = [galleryReferenceType, referenceCellType, "Files"];
const cellKey = (reference: Reference) => `${reference.role}:${reference.id}`;

/** Where a pick goes: an empty slot of a role, or in place of a placed reference. */
export type ReferenceTarget = { role: ReferenceRole; replace?: Reference };

/**
 * The model's slots as numbered drop targets in slot order: each placed reference with its menu
 * (also on right-click or hold), then an empty cell while its role has room.
 */
export function ReferenceSlots({
  references,
  slots,
  target,
  onChoose,
  onChange,
  onDrop,
  onView,
}: {
  references: Reference[];
  slots: Slot[];
  target: ReferenceTarget | null;
  onChoose: (target: ReferenceTarget) => void;
  onChange: (references: Reference[]) => void;
  onDrop: (data: DataTransfer, target: ReferenceTarget) => void;
  onView: (reference: Reference) => void;
}) {
  const [menu, setMenu] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const dropProps = (key: string, into: ReferenceTarget) => ({
    "data-over": over === key || undefined,
    onDragOver: (event: DragEvent) => {
      if (!accepted.some((type) => event.dataTransfer.types.includes(type))) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = event.dataTransfer.types.includes(referenceCellType)
        ? "move"
        : "copy";
      setOver(key);
    },
    onDragLeave: () => setOver((current) => (current === key ? null : current)),
    onDrop: (event: DragEvent) => {
      if (!accepted.some((type) => event.dataTransfer.types.includes(type))) return;
      event.preventDefault();
      setOver(null);
      onDrop(event.dataTransfer, into);
    },
  });
  function move(peers: Reference[], reference: Reference, step: number) {
    const neighbour = peers[peers.indexOf(reference) + step];
    if (!neighbour) return;
    const next = [...references];
    const [from, to] = [next.indexOf(reference), next.indexOf(neighbour)];
    [next[from], next[to]] = [next[to]!, next[from]!];
    onChange(next);
  }
  // Cells, placed and empty, number on from the slots before them.
  const starts: number[] = [];
  let numbered = 0;
  for (const slot of slots) {
    starts.push(numbered);
    const placed = references.filter((reference) => reference.role === slot.role).length;
    numbered += placed + (placed < slot.max ? 1 : 0);
  }
  return (
    <div
      className={`${classes.slots} ${pickerClasses.thumbnailSize}`}
      role="group"
      aria-label="Reference Slots"
    >
      {slots.map((slot, index) => {
        const peers = references.filter((reference) => reference.role === slot.role);
        const empty = peers.length < slot.max;
        return (
          <div key={slot.role} className={classes.group} data-many={slot.max > 1 || undefined}>
            <div className={classes.cells}>
              {peers.map((reference, position) => {
                const number = starts[index]! + position + 1;
                const key = cellKey(reference);
                const label = referenceName(reference, references);
                const remove = () => onChange(references.filter((each) => each !== reference));
                const startDrag = (event: DragEvent<HTMLElement>) => {
                  event.dataTransfer.effectAllowed = "copyMove";
                  event.dataTransfer.setData(referenceCellType, key);
                  const picture = event.currentTarget
                    .closest(`.${classes.frame}`)
                    ?.querySelector("img");
                  if (picture?.naturalWidth) dragPicture(event.dataTransfer, picture);
                };
                return (
                  <div key={key} className={classes.frame}>
                    <Menu
                      withinPortal={false}
                      position="bottom-start"
                      width={menuWidth}
                      opened={menu === key}
                      onChange={(open) =>
                        setMenu((last) => (open ? key : last === key ? null : last))
                      }
                    >
                      <Menu.Target>
                        <UnstyledButton
                          className={classes.cell}
                          aria-label={label}
                          data-target={target?.replace === reference || undefined}
                          draggable
                          onDragStart={startDrag}
                          {...dropProps(key, { replace: reference, role: slot.role })}
                          {...contextMenuHandlers(() => setMenu(key))}
                        >
                          <Image
                            src={mediaThumb(reference.id)}
                            alt=""
                            h="100%"
                            w="100%"
                            fit="cover"
                            fallbackSrc=""
                            draggable={false}
                          />
                          <Badge
                            className={classes.number}
                            size="xs"
                            circle
                            variant="filled"
                            color="dark"
                          >
                            {number}
                          </Badge>
                        </UnstyledButton>
                      </Menu.Target>
                      <Menu.Dropdown aria-label={label}>
                        {peers.length > 1 && (
                          <>
                            <Menu.Item
                              leftSection={<ArrowLeft size={iconSizes.md} />}
                              disabled={position === 0}
                              onClick={() => move(peers, reference, -1)}
                            >
                              Move Earlier
                            </Menu.Item>
                            <Menu.Item
                              leftSection={<ArrowRight size={iconSizes.md} />}
                              disabled={position === peers.length - 1}
                              onClick={() => move(peers, reference, 1)}
                            >
                              Move Later
                            </Menu.Item>
                          </>
                        )}
                        <Menu.Item
                          leftSection={<icons.preview size={iconSizes.md} />}
                          onClick={() => onView(reference)}
                        >
                          Preview
                        </Menu.Item>
                        <Menu.Item
                          leftSection={<icons.replace size={iconSizes.md} />}
                          onClick={() => onChoose({ replace: reference, role: slot.role })}
                        >
                          Replace
                        </Menu.Item>
                        <Menu.Divider />
                        <Menu.Item
                          leftSection={<icons.clear size={iconSizes.md} />}
                          onClick={remove}
                        >
                          Remove
                        </Menu.Item>
                      </Menu.Dropdown>
                    </Menu>
                    <div className={`${tileClasses.actions} ${classes.actions}`}>
                      <Group gap="2xs" wrap="nowrap">
                        <Tooltip label="Preview">
                          <ActionIcon
                            className={tileClasses.control}
                            aria-label={`Preview ${label}`}
                            variant="default"
                            size={24}
                            onClick={() => onView(reference)}
                          >
                            <icons.preview size={iconSizes.sm} />
                          </ActionIcon>
                        </Tooltip>
                        <Tooltip label="Remove">
                          <ActionIcon
                            className={tileClasses.control}
                            aria-label={`Remove ${label}`}
                            variant="default"
                            size={24}
                            onClick={remove}
                          >
                            <icons.clear size={iconSizes.sm} />
                          </ActionIcon>
                        </Tooltip>
                      </Group>
                      {/* Drags like the cell itself; a click opens the cell's menu, which moves it too. */}
                      <Tooltip label="Drag to Reorder">
                        <ActionIcon
                          className={tileClasses.control}
                          aria-label={`Drag ${label}`}
                          variant="default"
                          size={24}
                          style={{ cursor: "grab" }}
                          draggable
                          onDragStart={startDrag}
                          onClick={() => setMenu(key)}
                        >
                          <GripVertical size={iconSizes.sm} />
                        </ActionIcon>
                      </Tooltip>
                    </div>
                  </div>
                );
              })}
              {empty &&
                (() => {
                  const number = starts[index]! + peers.length + 1;
                  const active = !!target && !target.replace && target.role === slot.role;
                  return (
                    <UnstyledButton
                      className={classes.cell}
                      data-empty
                      data-target={active || undefined}
                      aria-pressed={active}
                      aria-label={`Slot ${number} · ${slot.label}`}
                      onClick={() => onChoose({ role: slot.role })}
                      {...dropProps(`${slot.role}:empty`, { role: slot.role })}
                    >
                      <icons.add size={iconSizes.lg} aria-hidden />
                      <Badge className={classes.number} size="xs" circle variant="default">
                        {number}
                      </Badge>
                    </UnstyledButton>
                  );
                })()}
            </div>
            <Text size="xs" c="dimmed" className={classes.caption}>
              {slot.label}
              {slot.max > 1 && ` · ${peers.length}/${slot.max}`}
            </Text>
          </div>
        );
      })}
    </div>
  );
}
