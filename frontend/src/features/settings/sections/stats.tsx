import { Show } from "solid-js";

import { count, shortDate } from "../../../lib/format";
import { modelName, useModels } from "../../../queries/models";
import { useStats } from "../../../queries/settings";
import { Group } from "../../../ui/group";
import { Facts } from "../../../ui/row";

/** "6 Dec 2026" from a date as Studio sends it, read in this time zone. */
const day = (date?: string) =>
  date ? `${shortDate(new Date(`${date}T00:00`))} ${date.slice(0, 4)}` : "";
/** "2 h 5 min", "4 min" or "12 s". */
function long(ms: number) {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}
const number = (n: number) => n.toLocaleString("en-AU", { maximumFractionDigits: 1 });

/** Stats: what this account has made, at a glance. */
export default function Stats() {
  const stats = useStats();
  const models = useModels();
  return (
    <Show when={stats.data}>
      {(s) => (
        <>
          <Group title="Made">
            <Facts
              rows={[
                ["Images", number(s().images)],
                ["Videos", number(s().videos)],
                ["Audio", s().audio ? number(s().audio) : ""],
                ["Megapixels", number(s().megapixels)],
                ["Render Time", long(s().milliseconds)],
                ["Upscales", number(s().upscales)],
              ]}
            />
          </Group>
          <Group title="Activity">
            <Facts
              rows={[
                ["Active Days", number(s().activeDays)],
                [
                  "Busiest Day",
                  s().busiestDay &&
                    `${day(s().busiestDay)} · ${count(s().busiestOutputs, "result")}`,
                ],
                ["Current Streak", count(s().streak, "day")],
                ["First Result", day(s().firstDay)],
                ["Longest Streak", count(s().longestStreak, "day")],
                ["Most-Used Model", s().model && modelName(models.data, s().model!)],
              ]}
            />
          </Group>
        </>
      )}
    </Show>
  );
}
