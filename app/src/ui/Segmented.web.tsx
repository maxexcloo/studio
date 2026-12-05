import { Icon } from "./Icon";
import type { SegmentedProps } from "./types";
import { Segment, Segmented as Pill } from "./web/segmented";
import { badgeLabel, SpaceBadge, toneText } from "./web/space-badge";

export function Segmented({ compact, label, onChange, options, value }: SegmentedProps) {
  return (
    <Pill label={label} onValueChange={onChange} value={value}>
      {options.map((option) => (
        <Segment
          key={option.value}
          aria-label={compact || option.badge ? badgeLabel(option.label, option.badge) : undefined}
          className={option.tone && toneText[option.tone]}
          compact={compact}
          title={compact ? option.label : undefined}
          value={option.value}
        >
          {option.icon && <Icon color="currentColor" name={option.icon} size={compact ? 20 : 16} />}
          {!compact && option.label}
          <SpaceBadge badge={option.badge} />
        </Segment>
      ))}
    </Pill>
  );
}
