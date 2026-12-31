import type { JSX } from "@solidjs/web";
import type { IconNode } from "lucide";

const SVG = "http://www.w3.org/2000/svg";
const built = new WeakMap<IconNode, SVGSVGElement>();
/** An icon's shapes, built once per icon and cloned for each use, rather than rendered shape by shape. */
function shapes(of: IconNode) {
  let svg = built.get(of);
  if (!svg) {
    svg = document.createElementNS(SVG, "svg");
    for (const [tag, attrs] of of) {
      const shape = document.createElementNS(SVG, tag);
      for (const [name, value] of Object.entries(attrs)) shape.setAttribute(name, String(value));
      svg.append(shape);
    }
    built.set(of, svg);
  }
  return [...(svg.cloneNode(true) as SVGSVGElement).children];
}

/** A Lucide icon from the framework-free `lucide` package (lucide-solid supports Solid 1 only). */
export function Icon(props: { of: IconNode; class?: JSX.ClassValue }) {
  // Kept while `of` recomputes to the same icon, as on each key typed, rather than cloned again.
  let of: IconNode | undefined,
    drawn: Element[] = [];
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      class={["icon", props.class]}
    >
      {of === props.of ? drawn : (drawn = shapes((of = props.of)))}
    </svg>
  );
}

/** An icon as a menu row or an action holds it. */
export const icon = (of: IconNode) => <Icon of={of} />;

/** Like and Dislike's icons everywhere (stored as star and hide). */
export { ThumbsDown as DISLIKE, ThumbsUp as LIKE } from "lucide";
