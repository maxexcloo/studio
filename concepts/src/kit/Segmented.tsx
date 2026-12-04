import { ToggleButton, ToggleButtonGroup } from "react-aria-components";

import { Icon, type IconName } from "./Icon";

import styles from "./Segmented.module.css";

export type Segment = { icon?: IconName; id: string; label: string };

type SegmentedProps = {
  label: string;
  onChange: (id: string) => void;
  segments: Segment[];
  value: string;
};

/** A segmented control: one choice among two to five, always one selected. */
export function Segmented({ label, onChange, segments, value }: SegmentedProps) {
  return (
    <ToggleButtonGroup
      aria-label={label}
      className={styles.group}
      disallowEmptySelection
      onSelectionChange={(keys) => {
        const [next] = keys;
        if (next !== undefined) onChange(String(next));
      }}
      selectedKeys={[value]}
      selectionMode="single"
    >
      {segments.map((segment) => (
        <ToggleButton className={styles.segment} id={segment.id} key={segment.id}>
          {segment.icon && <Icon name={segment.icon} size="small" />}
          {segment.label}
        </ToggleButton>
      ))}
    </ToggleButtonGroup>
  );
}
