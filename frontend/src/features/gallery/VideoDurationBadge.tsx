import { Badge } from "@mantine/core";

import classes from "./VideoDurationBadge.module.css";

export function VideoDurationBadge({
  duration,
  inline,
  compact,
}: {
  duration: string;
  inline?: boolean;
  compact?: boolean;
}) {
  if (!duration) return null;
  return (
    <Badge
      component="span"
      className={classes.badge}
      color="dark"
      variant="filled"
      size="xs"
      data-inline={inline || undefined}
      data-compact={compact || undefined}
    >
      {duration}
    </Badge>
  );
}
