import {
  ActionIcon,
  Button,
  type FloatingPosition,
  Loader,
  Menu,
  VisuallyHidden,
} from "@mantine/core";
import { ChevronDown } from "lucide-react";
import { type MouseEvent, type ReactNode, type RefObject, createContext, memo, use } from "react";

import { OptionsMenu } from "./ActionMenu";
import { type Action, hasOptions } from "./actions";
import { icons } from "./icons";

import classes from "./ActionBar.module.css";

/**
 * A bar action: an icon with a tooltip, or `labelled` its name beside its icon. A control with
 * options shows ▾, except ⋯ More, and opens them on click.
 */
export const ActionControl = memo(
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
    const working = action.loading && action.working;
    const reason = (disabled && action.description) || working;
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
    // Slow work shows on the control that started it, in place of its icon.
    const icon = working ? (
      <Loader size={labelled ? 16 : 18} />
    ) : (
      Icon && <Icon size={labelled ? 16 : 18} fill={pressed ? "currentColor" : "none"} />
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
    const status = working && <VisuallyHidden role="status">{working}</VisuallyHidden>;
    if (!options)
      return (
        <>
          {control}
          {status}
        </>
      );
    return (
      <>
        {status}
        <OptionsMenu
          action={action}
          latest={latest}
          position={menuPosition}
          target={<Menu.Target>{control}</Menu.Target>}
        />
      </>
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
  action.working,
  action.emphasis,
  action.link?.href,
  action.link?.download,
  // An open menu shows its options' settings (Animate's Length) as they change.
  action.menu && JSON.stringify(action.menu, optionLook),
];

export const BarTooltip = createContext({
  show: (_target: HTMLElement, _label: ReactNode) => {},
  hide: (_target: HTMLElement) => {},
});
