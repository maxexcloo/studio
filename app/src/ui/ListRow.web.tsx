// A list row as shadcn's Item: title and trailing detail over one muted line, hairlines between
// rows, with the same context menu as everywhere else.
import { LinkMenu } from "./LinkMenu";
import type { ListRowProps } from "./types";

export function ListRow({ actions, detail, href, subtitle, title }: ListRowProps) {
  return (
    <LinkMenu actions={actions} href={href} label={title}>
      <span className="flex flex-col gap-0.5 border-b px-1 py-3 hover:bg-muted/60">
        <span className="flex items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate text-sm font-semibold">{title}</span>
          {detail && (
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{detail}</span>
          )}
        </span>
        {subtitle && <span className="truncate text-sm text-muted-foreground">{subtitle}</span>}
      </span>
    </LinkMenu>
  );
}
