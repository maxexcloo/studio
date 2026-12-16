export const Row = (props: { label: string; children: unknown }) => (
  <div class="flex min-h-8 items-center justify-between gap-4 py-1 text-sm">
    <span class="shrink-0 text-muted">{props.label}</span>
    <span class="min-w-0 truncate text-right">{props.children as never}</span>
  </div>
);
