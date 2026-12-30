import { Dynamic, type ComponentProps, type JSX } from "@solidjs/web";
import { ArrowUpRight, ExternalLink } from "lucide";

import { Icon } from "../marks/icon";

/** The little mark every text link ends with: an arrow within Studio, a box where it leaves for another tab. */
export const LinkIcon = (props: { away?: boolean }) => (
  <Icon
    of={props.away ? ExternalLink : ArrowUpRight}
    class="ml-0.5 inline size-[0.9em]! shrink-0 align-[-0.1em] opacity-70"
  />
);

type AnchorProps = ComponentProps<"a"> & { href: string };
type ButtonLinkProps = Omit<ComponentProps<"button">, "type"> & { href?: undefined };

/** A link in running text (anchor with `href`, or button with `onClick`): underlined, then its mark. */
export const TextLink = (props: AnchorProps | ButtonLinkProps): JSX.Element => (
  <Dynamic
    component={props.href !== undefined ? "a" : "button"}
    type={props.href !== undefined ? undefined : "button"}
    {...(props as object)}
    class={[
      "cursor-pointer rounded-sm text-left underline decoration-separator underline-offset-2 outline-none hover:decoration-current focus-visible:status-focused",
      props.class,
    ]}
  >
    {props.children}
    <LinkIcon away={"target" in props && props.target === "_blank"} />
  </Dynamic>
);
