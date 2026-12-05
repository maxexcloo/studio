import {
  ActionIcon,
  Button,
  Divider,
  type FloatingPosition,
  Menu,
  Paper,
  type PaperProps,
  SegmentedControl,
  Switch,
  Text,
  Tooltip,
  useMenuContext,
} from "@mantine/core";
import { ChevronDown, ChevronLeft, ChevronRight, type LucideIcon } from "lucide-react";
import {
  type ComponentProps,
  Fragment,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  createContext,
  memo,
  use,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { menuWidth, popupMiddlewares } from "../theme";
import { icons } from "./icons";
import { ChosenMark } from "./NameWithFlags";
import { useVisibleRect } from "./useKeyboard";
import { usePhone, useTouch } from "./usePhone";

import classes from "./ActionBar.module.css";

/** One media or selection action, shown as a menu item or an action bar control. */
export interface Action {
  id: string;
  /** The menu label. Bar controls omit its trailing ellipsis. */
  label: string;
  /** One short line under its menu label, for what the label can't say (why it can't run). */
  description?: string;
  /** Every bar action has one; a menu option may go without (a suggested change). */
  icon?: LucideIcon;
  /** A marker after a menu label, such as an uncensored template's flame. */
  marker?: LucideIcon;
  /**
   * A bar's main choice, such as Dream's Pass and Like: when labelled, a full-size round button in
   * this variant, at the bar's ends around the smaller icons.
   */
  emphasis?: "default" | "filled";
  /** A toggled-on action (Like): a filled icon, pressed state and the primary colour in bars. */
  pressed?: boolean;
  /** An on/off option: a checked menu item (Show Upscale), or with `keepOpen` a switch row. */
  checked?: boolean;
  /** The choice in a single-selection submenu. */
  selected?: boolean;
  color?: "red";
  disabled?: boolean;
  /** Its work is running: the action greys out until it finishes. */
  loading?: boolean;
  /** Anchor attributes make the action a link (downloads). */
  link?: { href?: string; download?: string | boolean };
  onClick?: () => void;
  /** The menu stays open for actions that finish in place. */
  keepOpen?: boolean;
  /**
   * Its options: a click opens them. The first is its usual action,
   * so a control with options has no click of its own.
   */
  menu?: ActionGroups;
  /** A setting between a few values (Cloud or Local), a segmented control in menus. */
  choice?: {
    value: string;
    options: { value: string; label: string }[];
    onChange: (value: string) => void;
  };
  /** Names its group in menus (Templates, Suggestions) rather than acting. */
  heading?: boolean;
  /** Runs as its options show, so they load only when wanted (an item's suggestions). */
  onOpen?: () => void;
  /** An observer mounted only while this option is visible. */
  whenShown?: ReactNode;
}
/** Groups are separated by dividers, in menus and bars alike. */
export type ActionGroups = Action[][];

const shown = (groups: ActionGroups) => groups.filter((group) => group.length > 0);
const hasOptions = (action: Action) => Boolean(action.menu && shown(action.menu).length);

/** The action with this id in the groups or any of their options, for keyboard shortcuts. */
export function findAction(groups: ActionGroups, id: string): Action | undefined {
  for (const action of groups.flat()) {
    if (action.id === id) return action;
    const nested = action.menu && findAction(action.menu, id);
    if (nested) return nested;
  }
}

/**
 * A menu's setting rather than an action: a segmented choice, or an on/off option that keeps the
 * menu open (Review Prompt, Face Detail).
 */
const isSetting = (action: Action) =>
  Boolean(
    action.choice ||
    (action.keepOpen && action.checked !== undefined) ||
    action.menu?.some((group) => group.some((option) => option.selected !== undefined)),
  );

/** What clicking the action does: its own click, or with options the first that isn't a setting. */
export const usualAction = (action: Action): Action | undefined =>
  action.menu ? action.menu.flat().find((option) => !isSetting(option) && !option.heading) : action;

/** Tells an opened action its options are showing. */
const opened = (action: Action) => action.onOpen && <Opened onOpen={action.onOpen} />;

/** Tells an action its options are showing; they mount only while open. */
function Opened({ onOpen }: { onOpen: () => void }) {
  useEffect(onOpen, []);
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

function useSideMenus() {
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

/** The groups as Menu items. Render inside a Menu.Dropdown. */
export function ActionMenuItems({
  groups,
  leading,
}: {
  groups: ActionGroups;
  leading?: ReactNode;
}) {
  const preferSideMenus = useSideMenus() && groups.some((group) => group.some(({ menu }) => menu));
  const [scrolling, setScrolling] = useState(false);
  const content = useRef<HTMLDivElement>(null);
  const [path, setPath] = useState<string[]>([]);
  const focus = useRef<string | null>(null);
  const uid = useId();
  const sideMenus = preferSideMenus && !scrolling && !path.length;
  useLayoutEffect(() => {
    const rows = content.current;
    const dropdown = rows?.closest<HTMLElement>("[data-menu-dropdown]");
    if (!preferSideMenus || !rows || !dropdown) return;
    // Mantine's side popups are inside their parent dropdown and would be clipped by scrolling.
    const measure = () => {
      const { paddingTop, paddingBottom } = getComputedStyle(dropdown);
      const available = dropdown.clientHeight - parseFloat(paddingTop) - parseFloat(paddingBottom);
      if (available > 0) setScrolling(rows.offsetHeight > available + 1);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(dropdown);
    observer.observe(rows);
    measure();
    return () => observer.disconnect();
  }, [preferSideMenus, path.length]);
  const levels: Action[] = [];
  let items = groups;
  if (!sideMenus)
    for (const id of path) {
      const branch = items.flat().find((item) => item.id === id);
      if (!branch?.menu) break;
      levels.push(branch);
      items = branch.menu;
    }
  const level = levels.at(-1);
  const backId = `${uid}-back`;
  const goBack = () => {
    if (!level) return;
    if (document.activeElement?.closest("[data-menu-dropdown]"))
      focus.current = `${uid}-${level.id}`;
    setPath(path.slice(0, levels.length - 1));
  };
  const showPath = (branch: string[], keyboard = false) => {
    if (keyboard || document.activeElement?.closest("[data-menu-dropdown]")) focus.current = backId;
    setPath(branch);
  };
  useLayoutEffect(() => {
    if (!focus.current) return;
    const target =
      document.getElementById(focus.current) ??
      content.current?.querySelector<HTMLElement>(
        `[data-action-focus="${CSS.escape(focus.current)}"]`,
      );
    target?.focus();
    focus.current = null;
  }, [path]);
  const rows = (
    <MenuRows
      groups={items}
      uid={uid}
      onSelected={level ? goBack : undefined}
      onOversized={sideMenus ? showPath : undefined}
      drill={
        sideMenus
          ? undefined
          : (id, keyboard) => showPath([...path.slice(0, levels.length), id], keyboard)
      }
    />
  );
  if (!level)
    return (
      <div className={sideMenus ? classes.sideOptions : undefined} ref={content}>
        {leading}
        {rows}
      </div>
    );
  return (
    <div
      className={classes.menuPage}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft" && (event.target as Element).matches("[data-menu-item]"))
          goBack();
      }}
    >
      <Menu.Item
        id={backId}
        aria-label="Back"
        leftSection={<ChevronLeft size={16} />}
        rightSection={
          <Text size="xs" c="dimmed" truncate className={classes.menuTitle}>
            {level.label}
          </Text>
        }
        closeMenuOnClick={false}
        onClick={goBack}
      >
        Back
      </Menu.Item>
      <Menu.Divider />
      <div role="group" aria-label={level.label} className={classes.menuOptions} key={level.id}>
        {opened(level)}
        {rows}
      </div>
    </div>
  );
}

function MenuRows({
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
            role={checked === undefined ? undefined : "menuitemcheckbox"}
            renderRoot={
              selected === undefined
                ? undefined
                : (props) => <button {...props} role="menuitemradio" />
            }
            aria-checked={selected ?? checked}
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

/** Phone action menus follow the visible room as the keyboard or browser chrome moves. */
export function useActionMenuBounds(opened: boolean) {
  const sideMenus = useSideMenus();
  const visible = useVisibleRect(!sideMenus && opened);
  if (sideMenus) return {};
  const bounds = { padding: 12, rootBoundary: visible ?? ("viewport" as const) };
  return {
    middlewares: { flip: bounds, shift: { ...bounds, crossAxis: true }, size: bounds },
    preventPositionChangeWhenVisible: false,
  };
}

/** A control's options as a menu opening on the `position` side; the tooltip never lingers over it. */
export function OptionsMenu({
  action: given,
  latest,
  position,
  target,
}: {
  action: Action;
  /** The bar's latest actions by id, which a memoised control's menu reads as it opens. */
  latest?: RefObject<Map<string, Action>>;
  position: FloatingPosition;
  target: ReactNode;
}) {
  const action = latest?.current.get(given.id) ?? given;
  // Each opening starts at the top level.
  const [opening, setOpening] = useState(0);
  const [opened, setOpened] = useState(false);
  const bounds = useActionMenuBounds(opened);
  const dropdown = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  return (
    <Menu
      {...bounds}
      position={position}
      width={menuWidth}
      // An option that moves focus itself (a Custom… dialog) keeps it; otherwise it
      // returns to the control that opened the menu.
      returnFocus={false}
      onClose={() =>
        setTimeout(() => {
          if (!document.activeElement || document.activeElement === document.body)
            opener.current?.focus({ preventScroll: true });
        })
      }
      onChange={(open) => {
        setOpened(open);
        // The closing menu hands focus back at once rather than at the end of its transition, so
        // keys meanwhile reach the page rather than the fading menu, and a dialog an option opens
        // returns focus to the control. An option that turns its control busy disables it, so
        // focus may not stay there.
        const focused = document.activeElement;
        if (!open && focused instanceof HTMLElement && dropdown.current?.contains(focused)) {
          focused.blur();
          opener.current?.focus({ preventScroll: true });
        }
      }}
      onOpen={() => {
        opener.current =
          document.activeElement instanceof HTMLElement ? document.activeElement : null;
        (latest?.current.get(given.id) ?? given).onOpen?.();
        setOpening((count) => count + 1);
      }}
    >
      {target}
      <Menu.Dropdown ref={dropdown}>
        <ActionMenuItems key={opening} groups={action.menu!} />
      </Menu.Dropdown>
    </Menu>
  );
}

/**
 * A bar action: an icon with a tooltip, or `labelled` its name beside its icon. A control with
 * options shows ▾, except ⋯ More, and opens them on click.
 */
const ActionControl = memo(
  function ActionControl({
    action,
    latest,
    labelled,
    stacked,
    menuPosition,
  }: {
    action: Action;
    latest: RefObject<Map<string, Action>>;
    labelled: boolean;
    stacked: boolean;
    menuPosition: FloatingPosition;
  }) {
    const { icon: Icon, pressed, color, link } = action;
    const label = action.label.replace(/…$/, "");
    const onClick = () => latest.current.get(action.id)?.onClick?.();
    const disabled = action.disabled || action.loading;
    const options = hasOptions(action);
    // ⋯ already says it holds more, so it carries no ▾.
    const chevron = options && Icon !== icons.more;
    // A disabled control that says why stays hoverable and focusable (Mantine's `data-disabled`) so
    // its tooltip can show.
    const reason = disabled && action.description;
    // The bar's one tooltip names an icon, or says why a control is disabled.
    const tooltip = use(BarTooltip);
    const tip =
      labelled && !reason
        ? {}
        : {
            onMouseEnter: (event: MouseEvent<HTMLElement>) => {
              if (event.currentTarget.ariaExpanded !== "true")
                tooltip.show(
                  event.currentTarget,
                  reason ? (
                    <>
                      {label}
                      <br />
                      {reason}
                    </>
                  ) : (
                    label
                  ),
                );
            },
            onMouseLeave: (event: MouseEvent<HTMLElement>) => tooltip.hide(event.currentTarget),
            onPointerDown: (event: MouseEvent<HTMLElement>) => tooltip.hide(event.currentTarget),
          };
    const props = {
      ...tip,
      className: classes.action,
      variant: "subtle",
      color: color || (pressed ? undefined : "gray"),
      "aria-pressed": pressed,
      ...(reason
        ? { "data-disabled": true, "aria-disabled": true, "aria-description": reason }
        : { disabled }),
      ...(options || reason
        ? {}
        : link
          ? { component: "a" as const, ...(disabled ? { download: link.download } : link) }
          : { onClick }),
    } as const;
    const icon = Icon && (
      <Icon size={labelled ? 16 : 18} fill={pressed ? "currentColor" : "none"} />
    );
    const emphasis = action.emphasis && {
      variant: action.emphasis,
      color: undefined,
      radius: "xl",
    };
    const control =
      labelled && stacked && !emphasis ? (
        // The name under the icon, its ▾ beside the name.
        <Button
          size="compact-xs"
          classNames={{ root: classes.stacked, label: classes.stackedLabel }}
          {...props}
        >
          {icon}
          <span>
            {label}
            {chevron && <ChevronDown size={10} />}
          </span>
        </Button>
      ) : labelled ? (
        <Button
          size={emphasis ? undefined : "compact-sm"}
          leftSection={icon}
          rightSection={chevron ? <ChevronDown size={14} /> : undefined}
          {...props}
          {...emphasis}
        >
          {label}
        </Button>
      ) : chevron ? (
        // The icon with a small ▾, as round as the plain icons beside it.
        <Button
          size="sm"
          radius="xl"
          aria-label={label}
          rightSection={<ChevronDown size={12} />}
          classNames={{ root: classes.options, section: classes.chevron }}
          {...props}
        >
          {icon}
        </Button>
      ) : (
        <ActionIcon aria-label={label} {...props}>
          {icon}
        </ActionIcon>
      );
    if (!options) return control;
    return (
      <OptionsMenu
        action={action}
        latest={latest}
        position={menuPosition}
        target={<Menu.Target>{control}</Menu.Target>}
      />
    );
  },
  // A step between items renders only the controls whose look changed; their clicks and menus read
  // the bar's latest actions.
  (last, next) =>
    last.labelled === next.labelled &&
    last.stacked === next.stacked &&
    last.menuPosition === next.menuPosition &&
    controlLook(last.action).every((value, index) => value === controlLook(next.action)[index]),
);

// Options' values, without their handlers, icons or observers.
const optionLook = (_key: string, value: unknown) =>
  typeof value === "function" || (typeof value === "object" && value && "$$typeof" in value)
    ? undefined
    : value;

const controlLook = (action: Action) => [
  action.id,
  action.label,
  action.description,
  action.icon,
  action.pressed,
  action.color,
  action.disabled,
  action.loading,
  action.emphasis,
  action.link?.href,
  action.link?.download,
  // An open menu shows its options' settings (Animate's Length) as they change.
  action.menu && JSON.stringify(action.menu, optionLook),
];

const BarTooltip = createContext({
  show: (_target: HTMLElement, _label: ReactNode) => {},
  hide: (_target: HTMLElement) => {},
});

let lastFit = { key: "", room: 0, dropped: 0 };

/**
 * The action bar shared by the viewer and gallery selection: icon controls in divided groups; the
 * `labelled` ones show their names. Controls that overflow scroll sideways, or with `fit` stay on
 * one row by showing the last labelled ones as icons alone, then drawing their ▾ closer, and only
 * past that wrap onto another
 * row a whole group at a time, spaced apart rather than divided so no divider ends a row. Menus
 * open above it unless `menuPosition` says otherwise.
 */
export function ActionBarGroups({
  groups,
  labelled = [],
  menuPosition = "top",
  fit = false,
  stacked = false,
  scroll = false,
  equal = false,
}: {
  groups: ActionGroups;
  labelled?: string[];
  menuPosition?: FloatingPosition;
  fit?: boolean;
  /** Groups phone controls compactly, stacking any retained names. */
  stacked?: boolean;
  /** Keep controls at their touch width in a bar that scrolls as a whole. */
  scroll?: boolean;
  /** Give every named choice the same share of the row. */
  equal?: boolean;
}) {
  const phone = usePhone();
  const row = useRef<HTMLDivElement>(null);
  const actions = shown(groups).flat();
  const latest = useRef(new Map<string, Action>());
  latest.current = new Map(actions.map((action) => [action.id, action]));
  const named = actions.filter((action) => (!phone || equal) && labelled.includes(action.id));
  // Removing a label can shrink the bar. Try the full labels again when the room grows.
  const key = `${phone}:${named.map((action) => action.id).join()}:${actions.map((action) => `${action.id}:${action.label}`).join()}`;
  // A bar remounted with the same actions (the viewer's next item) starts from the last fit, rather
  // than laying out once per dropped name again.
  const [fitted, setFitted] = useState(() =>
    lastFit.key === key ? lastFit : { key, room: 0, dropped: 0 },
  );
  const dropped = fitted.key === key ? fitted.dropped : 0;
  const tight = fit && dropped >= named.length;
  const wrap = fit && dropped > named.length;
  const names = new Set(
    named.slice(0, Math.max(0, named.length - dropped)).map((action) => action.id),
  );
  useLayoutEffect(() => {
    if (!fit) return;
    const bar = row.current!;
    const room = bar.parentElement!.clientWidth;
    if (fitted.key !== key || fitted.room < room) setFitted({ key, room, dropped: 0 });
    else if (!wrap && bar.scrollWidth > bar.clientWidth)
      setFitted({ key, room, dropped: dropped + 1 });
    else if (fitted.room !== room) setFitted({ key, room, dropped });
    else lastFit = fitted;
  });
  useEffect(() => {
    if (!fit) return;
    // Its first report is the size the layout effect has already fitted.
    let first = true;
    const observer = new ResizeObserver(() => {
      if (!first) setFitted((last) => ({ ...last }));
      first = false;
    });
    observer.observe(row.current!.parentElement!);
    // Names measured before the font loaded fit again with it.
    if (document.fonts.status !== "loaded")
      void document.fonts.ready.then(() => setFitted((last) => ({ ...last, room: 0 })));
    return () => observer.disconnect();
  }, [fit]);
  const setTip = useRef<SetTip>(() => {});
  const tooltip = useMemo(
    () => ({
      show: (target: HTMLElement, label: ReactNode) =>
        setTip.current({ target, label, opened: true }),
      hide: (target: HTMLElement) =>
        setTip.current((tip) => (tip?.target === target ? { ...tip, opened: false } : tip)),
    }),
    [],
  );
  return (
    <div
      ref={row}
      className={classes.actions}
      data-fit={fit || undefined}
      data-tight={tight || undefined}
      data-wrap={wrap || undefined}
      data-stacked={stacked || undefined}
      data-scroll-row={scroll || undefined}
      data-equal={equal || undefined}
    >
      <BarTooltip value={tooltip}>
        {shown(groups).map((group, index) => {
          const controls = group.map((action) => (
            <ActionControl
              key={action.id}
              action={action}
              latest={latest}
              labelled={names.has(action.id)}
              stacked={stacked}
              menuPosition={menuPosition}
            />
          ));
          return wrap ? (
            <div key={group[0].id} className={classes.group}>
              {controls}
            </div>
          ) : (
            <Fragment key={group[0].id}>
              {index > 0 && <Divider orientation="vertical" className={classes.divider} />}
              {controls}
            </Fragment>
          );
        })}
      </BarTooltip>
      <BarTip setTip={setTip} />
    </div>
  );
}

type Tip = { target: HTMLElement; label: ReactNode; opened: boolean } | undefined;
type SetTip = (tip: Tip | ((tip: Tip) => Tip)) => void;

/** The bar's one tooltip, held apart so showing it renders nothing else. */
function BarTip({ setTip }: { setTip: { current: SetTip } }) {
  const [tip, set] = useState<Tip>();
  setTip.current = set;
  return tip ? (
    <Tooltip target={tip.target} opened={tip.opened} label={tip.label} hideDetached />
  ) : null;
}

type BarProps = ComponentProps<"div"> & { "aria-label": string };

export function ActionBarRow({ className, ...props }: BarProps) {
  return <div role="group" className={`${classes.row} ${className ?? ""}`} {...props} />;
}

export function ActionBarSurface({
  className,
  dock,
  ...props
}: PaperProps & BarProps & { dock?: boolean }) {
  return (
    <Paper
      role="group"
      withBorder
      radius="xl"
      shadow="lg"
      data-dock={dock || undefined}
      className={`${classes.bar} ${className ?? ""}`}
      {...props}
    />
  );
}
