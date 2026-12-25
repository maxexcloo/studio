import type { ComponentProps } from "@solidjs/web";
import { ArrowUpRight, ExternalLink } from "lucide";

import { Icon } from "./icon";

/** The little mark every text link ends with: an arrow within Studio, a box where it leaves for another tab. */
export const LinkIcon = (props: { away?: boolean }) => (
  <Icon
    of={props.away ? ExternalLink : ArrowUpRight}
    class="ml-0.5 inline size-[0.9em]! shrink-0 align-[-0.1em] opacity-70"
  />
);

/** A link in running text: underlined, then its mark. */
export const TextLink = (props: ComponentProps<"a">) => (
  <a
    {...props}
    class={[
      "rounded-sm underline decoration-separator underline-offset-2 outline-none hover:decoration-current focus-visible:status-focused",
      props.class,
    ]}
  >
    {props.children}
    <LinkIcon away={props.target === "_blank"} />
  </a>
);
