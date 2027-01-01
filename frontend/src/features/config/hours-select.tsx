import { Show } from "solid-js";

import { Select } from "../../ui/fields/select";

const ANY = "any";
/** Every half hour of the day, with the times a setting already holds. */
const times = (held: string[]) =>
  [
    ...new Set([
      ...Array.from(
        { length: 48 },
        (_, i) => `${String(i >> 1).padStart(2, "0")}:${i % 2 ? "30" : "00"}`,
      ),
      ...held,
    ]),
  ].sort();
/** Six hours after a time, wrapping past midnight. */
const later = (time: string) => {
  const [hour, minute] = time.split(":");
  return `${String((Number(hour) + 6) % 24).padStart(2, "0")}:${minute}`;
};
/** A daily span's ends, undefined for any hour. */
const ends = (span?: string) => {
  const [from, to] = (span ?? "").split("-").map((t) => t.trim().padStart(5, "0"));
  return from && to && from !== to ? { from, to } : undefined;
};

/** A daily span of hours, such as 01:00-07:00: when it starts and ends, or Any Hour. */
export function HoursSelect(props: {
  label: string;
  value?: string;
  disabled?: boolean;
  onChange: (span: string) => void;
}) {
  const span = () => ends(props.value);
  const start = (choice: string) => {
    if (choice === ANY) return props.onChange("00:00-00:00");
    const to = span()?.to;
    props.onChange(`${choice}-${to && to !== choice ? to : later(choice)}`);
  };
  return (
    <div class="flex min-w-0 items-center gap-2 max-md:w-full">
      <Select
        hideLabel
        class={span() ? "w-28 max-md:flex-1" : "w-72 max-md:w-full"}
        label={span() ? `${props.label} Start` : props.label}
        disabled={props.disabled}
        value={span()?.from ?? ANY}
        options={[{ value: ANY, label: "Any Hour" }, ...times(span() ? [span()!.from] : [])]}
        onChange={start}
      />
      <Show when={span()}>
        {(s) => (
          <>
            <span class="text-sm text-muted">to</span>
            <Select
              hideLabel
              class="w-28 max-md:flex-1"
              label={`${props.label} End`}
              disabled={props.disabled}
              value={s().to}
              options={times([s().to]).filter((t) => t !== s().from)}
              onChange={(to) => props.onChange(`${s().from}-${to}`)}
            />
          </>
        )}
      </Show>
    </div>
  );
}
