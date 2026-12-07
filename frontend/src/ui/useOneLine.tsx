import type { TextareaProps } from "@mantine/core";
import {
  type FocusEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { layerAbove, popupLayer } from "./popupClicks";

import classes from "./TextBox.module.css";

/**
 * A `oneLine` box rests on one line, ending in an ellipsis, and shows its whole text while focused
 * (on phones it always rests). `lineProps` go on its Textarea.
 */
export function useOneLine({
  oneLine,
  expandWithin,
  phone,
  field,
  value,
  props,
}: {
  oneLine: boolean;
  expandWithin?: string;
  phone: boolean;
  field: RefObject<HTMLTextAreaElement | null>;
  value: string;
  props: Pick<TextareaProps, "onBlur" | "onFocus">;
}) {
  const [expanded, setExpanded] = useState(false);
  const pressedWithin = useRef(false);
  const resting = oneLine && (phone || !expanded);
  useExpandWithin({
    expanded,
    expandWithin,
    phone,
    field,
    pressedWithin,
    collapse: () => setExpanded(false),
  });
  const line = useRef<HTMLSpanElement>(null);
  useRestingLine(resting, field, line);
  const lineProps = oneLine && {
    onFocus: (event: FocusEvent<HTMLTextAreaElement>) => {
      pressedWithin.current = false;
      setExpanded(true);
      props.onFocus?.(event);
    },
    onBlur: (event: FocusEvent<HTMLTextAreaElement>) => {
      const scope = expandWithin && event.currentTarget.closest(expandWithin);
      const next = event.relatedTarget;
      if (!scope || (!pressedWithin.current && !scope.contains(next) && !layerAbove(scope)))
        setExpanded(false);
      props.onBlur?.(event);
    },
    inputContainer: (children: ReactNode) => (
      <div className={classes.line} data-resting={(resting && Boolean(value)) || undefined}>
        {children}
        {resting && value && (
          <span ref={line} aria-hidden className={classes.summary}>
            {value}
          </span>
        )}
      </div>
    ),
  };
  return { resting, lineProps };
}

/**
 * Keeps an expanded one-line box open while presses land within `expandWithin` (its surrounding
 * controls or a layer above them); a click or Escape elsewhere in it collapses the box.
 */
function useExpandWithin({
  expanded,
  expandWithin,
  phone,
  field,
  pressedWithin,
  collapse,
}: {
  expanded: boolean;
  expandWithin?: string;
  phone: boolean;
  field: RefObject<HTMLTextAreaElement | null>;
  pressedWithin: RefObject<boolean>;
  collapse: () => void;
}) {
  const onCollapse = useEffectEvent(collapse);
  useEffect(() => {
    const scope = expandWithin && field.current?.closest(expandWithin);
    if (!expanded || phone || !scope) return;
    const press = (event: PointerEvent) => {
      const target = event.target as Element;
      pressedWithin.current =
        scope.contains(target) || Boolean(target.closest(popupLayer) && layerAbove(scope));
    };
    const outside = (event: MouseEvent) => {
      if (scope.contains(event.target as Node) || layerAbove(scope)) return;
      onCollapse();
      if (document.activeElement === field.current) field.current?.blur();
    };
    const escapeScope = (event: KeyboardEvent) => {
      pressedWithin.current = false;
      if (
        event.key !== "Escape" ||
        event.isComposing ||
        event.target === field.current ||
        !scope.contains(event.target as Node) ||
        layerAbove(scope, event)
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      onCollapse();
    };
    document.addEventListener("pointerdown", press, true);
    document.addEventListener("click", outside, true);
    document.addEventListener("keydown", escapeScope, true);
    return () => {
      document.removeEventListener("pointerdown", press, true);
      document.removeEventListener("click", outside, true);
      document.removeEventListener("keydown", escapeScope, true);
    };
  }, [expanded, expandWithin, phone, field, pressedWithin]);
}

/**
 * The resting line is drawn over the text, since WebKit ends no textarea in an ellipsis; it takes
 * the textarea's font, padding and border so the two line up.
 */
function useRestingLine(
  resting: boolean,
  fieldRef: RefObject<HTMLTextAreaElement | null>,
  lineRef: RefObject<HTMLSpanElement | null>,
) {
  useLayoutEffect(() => {
    const span = lineRef.current;
    if (!resting || !fieldRef.current || !span) return;
    const style = getComputedStyle(fieldRef.current);
    for (const key of [
      "borderLeftWidth",
      "borderRightWidth",
      "borderTopWidth",
      "fontFamily",
      "fontSize",
      "fontWeight",
      "letterSpacing",
      "lineHeight",
      "paddingTop",
      "paddingLeft",
      "paddingRight",
    ] as const)
      span.style[key] = style[key];
  });
}
