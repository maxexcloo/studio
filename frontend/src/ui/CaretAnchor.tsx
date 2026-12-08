import { usePopoverContext } from "@mantine/core";
import { useLayoutEffect } from "react";

const mirrored = [
  "boxSizing",
  "width",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
  "borderTopWidth",
  "borderRightWidth",
  "borderBottomWidth",
  "borderLeftWidth",
  "fontFamily",
  "fontSize",
  "fontStyle",
  "fontWeight",
  "letterSpacing",
  "lineHeight",
  "tabSize",
  "textTransform",
  "wordSpacing",
] as const;

/** The line box at `at` in `field`, in viewport coordinates, measured on a hidden copy of its text. */
function caretRect(field: HTMLTextAreaElement, at: number) {
  const style = getComputedStyle(field);
  const copy = document.createElement("div");
  for (const name of mirrored) copy.style[name] = style[name];
  Object.assign(copy.style, {
    position: "absolute",
    top: "0",
    left: "-9999px",
    visibility: "hidden",
    overflow: "hidden",
    whiteSpace: "pre-wrap",
    overflowWrap: "break-word",
  });
  copy.textContent = field.value.slice(0, at);
  const marker = copy.appendChild(document.createElement("span"));
  marker.textContent = "\u200b";
  document.body.append(copy);
  const box = field.getBoundingClientRect();
  const rect = new DOMRect(
    box.left + field.clientLeft + marker.offsetLeft - field.scrollLeft,
    box.top + field.clientTop + marker.offsetTop - field.scrollTop,
    0,
    marker.offsetHeight,
  );
  copy.remove();
  return rect;
}

/** Anchors the list to the line of the typed `@` in place of a target. */
export function CaretAnchor({ field, at }: { field: HTMLTextAreaElement; at: number }) {
  const { reference } = usePopoverContext();
  useLayoutEffect(() => {
    // Floating UI takes a virtual element; Mantine's type names only HTML elements.
    reference({
      getBoundingClientRect: () => caretRect(field, at),
      contextElement: field,
    } as never);
  }, [reference, field, at]);
  return null;
}
