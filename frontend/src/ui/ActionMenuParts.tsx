import { Menu, SegmentedControl, Switch, Text, useMenuContext } from "@mantine/core";
import { ChevronRight } from "lucide-react";
import { Fragment, useEffect, useEffectEvent, useId, useRef, useState } from "react";

import { menuWidth, popupMiddlewares } from "../theme";
import { type Action, type ActionGroups, isSetting, shown } from "./actions";
import { ChosenMark } from "./NameWithFlags";
import { usePhone, useTouch } from "./usePhone";

import classes from "./ActionBar.module.css";

/** Tells an opened action its options are showing. */
export const opened = (action: Action) => action.onOpen && <Opened onOpen={action.onOpen} />;

/** Tells an action its options are showing; they mount only while open. */
function Opened({ onOpen }: { onOpen: () => void }) {
  const open = useEffectEvent(onOpen);
  useEffect(() => open(), []);
  return null;
}

/**
 * A menu item's label with its one-line description, if any, under it; the label stays its
 * accessible name and the description describes it.
 */
const itemLabel = ({ label, description }: Action, describedBy: string) =>
  description ? (
    <>
      {label}
      <Text id={describedBy} size="xs" c="dimmed" lineClamp={1}>
        {description}
      </Text>
    </>
  ) : (
    label
  );
const described = ({ label, description }: Action, describedBy: string) =>
  description ? { "aria-label": label, "aria-describedby": describedBy } : {};

export function useSideMenus() {
  const phone = usePhone();
  const touch = useTouch();
  return !phone && !touch;
}

/** Whether a side menu where it was placed, flipped or shifted would cover a menu it opens from. */
function coversParents({
  x,
  y,
  rects,
  elements,
}: {
  x: number;
  y: number;
  rects: Record<"floating" | "reference", { x: number; y: number; width: number; height: number }>;
  elements: { reference: unknown };
}) {
  const trigger = elements.reference as Element;
  const { left, top } = trigger.getBoundingClientRect();
  const box = {
    left: left + x - rects.reference.x,
    top: top + y - rects.reference.y,
    width: rects.floating.width,
    height: rects.floating.height,
  };
  for (
    let menu = trigger.closest("[data-menu-dropdown]");
    menu;
    menu = menu.parentElement?.closest("[data-menu-dropdown]") ?? null
  ) {
    // Side menus start over their parent's border and padding, beside its items.
    const parent = menu.getBoundingClientRect();
    const style = getComputedStyle(menu);
    const insetLeft = parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft);
    const insetRight = parseFloat(style.borderRightWidth) + parseFloat(style.paddingRight);
    if (
      box.left < parent.right - insetRight &&
      box.left + box.width > parent.left + insetLeft &&
      box.top < parent.bottom &&
      box.top + box.height > parent.top
    )
      return true;
  }
  return false;
}

export function MenuRows({
  groups,
  uid,
  drill,
  onSelected,
  onOversized,
  visible = true,
}: {
  groups: ActionGroups;
  uid: string;
  drill?: (id: string, keyboard: boolean) => void;
  onSelected?: () => void;
  onOversized?: (branch: string[]) => void;
  visible?: boolean;
}) {
  const { opened: isOpen } = useMenuContext();
  const [expanded, setExpanded] = useState<string | null>(null);
  const selectionTrigger = useRef<HTMLButtonElement>(null);
  const closeSelection = () => {
    setExpanded(null);
    selectionTrigger.current?.focus();
  };
  const childUid = useId();
  const rows = shown(groups).map((group, index) => (
    <Fragment key={group[0].id}>
      {index > 0 && <Menu.Divider />}
      {group.map((action, position) => {
        const { id, label, icon: Icon, pressed, checked, selected, color, link, onClick } = action;
        const disabled = action.disabled || action.loading;
        const describedBy = `${childUid}-${index}-${position}-description`;
        const radioMenu = action.menu?.some((group) =>
          group.some((option) => option.selected !== undefined),
        );
        if (action.heading) return <Menu.Label key={id}>{label}</Menu.Label>;
        if (action.choice)
          return (
            <div key={id} className={classes.choice}>
              <Menu.Label>{label}</Menu.Label>
              <SegmentedControl
                size="xs"
                fullWidth
                aria-label={label}
                disabled={disabled}
                value={action.choice.value}
                onChange={action.choice.onChange}
                data={action.choice.options}
              />
            </div>
          );
        if (action.menu) {
          const open = expanded === id;
          const trigger = {
            color,
            leftSection: Icon && <Icon size={16} />,
            disabled,
            ref: radioMenu ? selectionTrigger : undefined,
            ...described(action, describedBy),
          };
          if (!drill) {
            const leaf = !action.menu.some((group) => group.some((option) => option.menu));
            return (
              <Menu.Sub
                key={id}
                opened={open}
                openDelay={100}
                onChange={(next) =>
                  setExpanded((previous) => (next ? id : previous === id ? null : previous))
                }
                middlewares={{
                  ...popupMiddlewares,
                  size: {
                    padding: 12,
                    ...(onOversized && {
                      apply(state) {
                        const { availableHeight, elements } = state;
                        if (!open) return;
                        if (
                          (!leaf &&
                            availableHeight > 0 &&
                            elements.floating.scrollHeight > availableHeight + 1) ||
                          coversParents(state)
                        )
                          onOversized([id]);
                      },
                    }),
                  },
                }}
              >
                <Menu.Sub.Target>
                  <Menu.Sub.Item
                    {...trigger}
                    data-action-focus={`${uid}-${id}`}
                    onClick={(event) => {
                      setExpanded(id);
                      if (event.detail !== 0) return;
                      const target = event.currentTarget;
                      requestAnimationFrame(() => {
                        const controls = target.getAttribute("aria-controls");
                        if (controls)
                          document
                            .getElementById(controls)
                            ?.querySelector<HTMLElement>("[data-menu-item]:not([data-disabled])")
                            ?.focus();
                      });
                    }}
                  >
                    {itemLabel(action, describedBy)}
                  </Menu.Sub.Item>
                </Menu.Sub.Target>
                <Menu.Sub.Dropdown
                  data-action-submenu
                  w={menuWidth}
                  style={leaf ? { overflowY: "auto", overscrollBehavior: "contain" } : undefined}
                >
                  <div role="group" aria-label={label}>
                    {opened(action)}
                    <MenuRows
                      groups={action.menu}
                      uid={`${childUid}-${id}`}
                      onSelected={radioMenu ? closeSelection : undefined}
                      onOversized={
                        onOversized ? (branch) => onOversized([id, ...branch]) : undefined
                      }
                      visible={visible && open}
                    />
                  </div>
                </Menu.Sub.Dropdown>
              </Menu.Sub>
            );
          }
          return (
            <Menu.Item
              key={id}
              {...trigger}
              id={`${uid}-${id}`}
              rightSection={<ChevronRight size={14} />}
              aria-haspopup="menu"
              aria-expanded={false}
              closeMenuOnClick={false}
              onClick={(event) => drill(id, event.detail === 0)}
              onKeyDown={(event) => {
                if (event.key === "ArrowRight") drill(id, true);
              }}
            >
              {itemLabel(action, describedBy)}
            </Menu.Item>
          );
        }
        return (
          <Menu.Item
            key={id}
            color={color}
            leftSection={Icon && <Icon size={16} fill={pressed ? "currentColor" : "none"} />}
            rightSection={
              isSetting(action) ? (
                // The row is the control; the switch only shows its state.
                <Switch
                  size="xs"
                  checked={checked}
                  disabled={disabled}
                  readOnly
                  tabIndex={-1}
                  aria-hidden
                  className={classes.switch}
                />
              ) : checked || selected ? (
                <ChosenMark chosen />
              ) : (
                action.marker && <action.marker size={14} aria-hidden />
              )
            }
            // Menu.Item names its own role, so a choice, a toggle (Like, Favourite) or an on/off
            // option renders its root to read as a radio or checkbox item.
            renderRoot={
              selected !== undefined
                ? (props) => <button {...props} role="menuitemradio" />
                : (checked ?? pressed) !== undefined && !link
                  ? (props) => <button {...props} role="menuitemcheckbox" />
                  : undefined
            }
            aria-checked={selected ?? checked ?? pressed}
            {...described(action, describedBy)}
            disabled={disabled}
            closeMenuOnClick={!action.keepOpen}
            {...(link && !disabled
              ? { component: "a" as const, ...link }
              : {
                  onClick:
                    selected === undefined || !onSelected
                      ? onClick
                      : () => {
                          onClick?.();
                          onSelected();
                        },
                })}
          >
            {itemLabel(action, describedBy)}
          </Menu.Item>
        );
      })}
    </Fragment>
  ));
  return [
    <Fragment key="visible-options">
      {isOpen && visible && groups.flat().map(({ whenShown }) => whenShown)}
    </Fragment>,
    ...rows,
  ];
}
