import type { JSX } from "@solidjs/web";
import { X } from "lucide";

import { count, duration } from "../../lib/format";
import { hostBar } from "../../lib/host";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { NoticeSlot } from "../../ui/notice-slot";

/** How many shots there are and how long they run, such as "6 Shots · 0:32". */
export const lengthOf = (shots: number, seconds: number) =>
  shots ? `${count(shots, "Shot")} · ${duration(seconds)}` : "No Shots";

export const Header = (props: {
  title: string;
  summary?: string;
  back: () => void;
  children?: JSX.Element;
}) => (
  <header ref={hostBar("top")} class="flex shrink-0 items-center gap-2 py-2 ps-4 pe-2 md:px-4">
    <NoticeSlot class="flex-1">
      <div class="min-w-0 flex-1">
        <h1 data-host="title" class="truncate text-base font-medium">
          {props.title}
        </h1>
        <p class="truncate text-xs text-muted tabular-nums empty:hidden">{props.summary}</p>
      </div>
    </NoticeSlot>
    {props.children}
    <Button variant="ghost" label="Close" data-host="back" onClick={() => props.back()}>
      <Icon of={X} />
    </Button>
  </header>
);
