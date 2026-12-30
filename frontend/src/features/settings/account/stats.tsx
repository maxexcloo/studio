import { Show } from "solid-js";

import { count, long, shortDate } from "../../../lib/values/format";
import { useStats } from "../../../queries/account";
import { Group } from "../../../ui/rows/group";
import { Facts } from "../../../ui/rows/row";

/** "6 Dec 2026" from a date as Studio sends it, read in this time zone. */
const day = (date?: string) =>
  date ? `${shortDate(new Date(`${date}T00:00`))} ${date.slice(0, 4)}` : "";
const number = (n: number) => n.toLocaleString("en-AU", { maximumFractionDigits: 1 });

/** Stats: what this account has made, at a glance. */
export default function Stats() {
  const stats = useStats();
  return (
    <Show when={stats.data}>
      {(s) => (
        <>
          <Group title="Days">
            <Facts
              rows={[
                ["Active Days", number(s().activeDays)],
                ["Busiest Day", day(s().busiestDay)],
                ["Current Streak", count(s().streak, "day")],
                ["First Result", day(s().firstDay)],
                ["Longest Streak", count(s().longestStreak, "day")],
                ["Most in a Day", s().busiestDay && count(s().busiestOutputs, "result")],
                ["Most-Used Model", s().modelName],
              ]}
            />
          </Group>
          <Group title="Made">
            <Facts
              rows={[
                ["Audio", s().audio ? number(s().audio) : ""],
                ["Images", number(s().images)],
                ["Megapixels", number(s().megapixels)],
                ["Render Time", long(s().milliseconds)],
                ["Upscales", s().upscales ? number(s().upscales) : ""],
                ["Videos", number(s().videos)],
              ]}
            />
          </Group>
        </>
      )}
    </Show>
  );
}
