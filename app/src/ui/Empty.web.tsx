// shadcn's Empty: one muted line and at most one outline button; failures read in red.
import { cn } from "cn";

import type { EmptyProps } from "./types";
import { Button } from "./web/button";
import { Empty as Frame, EmptyContent, EmptyDescription } from "./web/empty";

export function Empty({ action, failed, title }: EmptyProps) {
  return (
    <Frame className="min-h-72">
      <EmptyDescription className={cn(failed && "text-destructive")}>{title}</EmptyDescription>
      {action && (
        <EmptyContent>
          <Button onClick={action.onPress} size="sm" variant="outline">
            {action.title}
          </Button>
        </EmptyContent>
      )}
    </Frame>
  );
}
