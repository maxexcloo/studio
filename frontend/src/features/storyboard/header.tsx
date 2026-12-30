import type { JSX } from "@solidjs/web";
import { X } from "lucide";

import { count, duration } from "../../lib/values/format";
import { Button } from "../../ui/buttons/button";
import { Icon } from "../../ui/marks/icon";
import { NoticeSlot } from "../../ui/notices/notice-slot";

/** How many shots there are and how long they run, such as "6 Shots · 0:32". */
export const lengthOf = (shots: number, seconds: number) =>
  shots ? `${count(shots, "Shot")} · ${duration(seconds)}` : "No Shots";

export const Header = (props: {
  title: string;
  summary?: string;
  back: () => void;
  children?: JSX.Element;
}) => (
  <header class="flex shrink-0 items-center gap-2 py-2 ps-4 pe-2 md:px-4">
    <NoticeSlot class="flex-1">
      <div class="min-w-0 flex-1">
        <h1 class="truncate text-base font-medium">{props.title}</h1>
        <p class="truncate text-xs text-muted tabular-nums empty:hidden">{props.summary}</p>
      </div>
    </NoticeSlot>
    {props.children}
    <Button variant="ghost" label="Close" onClick={() => props.back()}>
      <Icon of={X} />
    </Button>
  </header>
);
