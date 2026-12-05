import { Icon } from "./Icon";
import type { SegmentedProps } from "./types";
import { Segment, Segmented as Pill } from "./web/segmented";

export function Segmented({ compact, label, onChange, options, value }: SegmentedProps) {
  return (
    <Pill label={label} onValueChange={onChange} value={value}>
      {options.map((option) => (
        <Segment
          key={option.value}
          aria-label={compact ? option.label : undefined}
          compact={compact}
          title={compact ? option.label : undefined}
          value={option.value}
        >
          {option.icon && <Icon color="currentColor" name={option.icon} size={compact ? 20 : 16} />}
          {!compact && option.label}
        </Segment>
      ))}
    </Pill>
  );
}
