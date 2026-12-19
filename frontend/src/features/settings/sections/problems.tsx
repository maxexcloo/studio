import { X } from "lucide";
import { createSignal, For, Show } from "solid-js";

import type { StoreProblemReport } from "../../../api/types.gen";
import { count, dateTime } from "../../../lib/format";
import { useClearProblems, useDeleteProblem, useProblems } from "../../../queries/admin";
import { Button } from "../../../ui/button";
import { Chip } from "../../../ui/chips";
import { Confirm } from "../../../ui/confirm";
import { CopyButton } from "../../../ui/copy-button";
import { Empty } from "../../../ui/empty";
import { Group } from "../../../ui/group";
import { Icon } from "../../../ui/icon";

/** Formats problem reports as a Markdown bullet list for issues or triage notes. */
export function formatProblemsMarkdown(items: StoreProblemReport[]): string {
  return items
    .map((item) => {
      const note = item.note.replace(/\s+/g, " ").trim();
      const details = [
        item.screen,
        item.route && `\`${item.route}\``,
        item.target && `target \`${item.target}\``,
        item.build && `build \`${item.build}\``,
        item.device,
        item.accountName && `by ${item.accountName}`,
        dateTime(item.createdAt),
      ]
        .filter(Boolean)
        .join(" · ");
      return `- **${note}**\n  ${details}`;
    })
    .join("\n");
}

/** Open problem reports submitted from the account menu or review mode, newest first. */
export default function Problems() {
  const problems = useProblems();
  const remove = useDeleteProblem();
  const clear = useClearProblems();
  const [clearing, setClearing] = createSignal(false);
  const items = () => problems.data ?? [];

  return (
    <>
      <Show
        when={items().length}
        fallback={
          <Empty title="No Problem Reports">
            Reports sent from the account menu appear here for triage.
          </Empty>
        }
      >
        <Group
          title={count(items().length, "Open Report")}
          action={
            <div class="flex flex-wrap items-center gap-2">
              <CopyButton text={formatProblemsMarkdown(items())} variant="secondary">
                Copy Markdown
              </CopyButton>
              <Button
                size="sm"
                variant="secondary"
                disabled={clear.isPending}
                onClick={() => setClearing(true)}
              >
                Clear All
              </Button>
            </div>
          }
        >
          <For each={items()} keyed={(item) => item.id}>
            {(item) => (
              <div class="flex items-start gap-3 py-3">
                <div class="min-w-0 flex-1 space-y-1">
                  <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <p class="text-sm font-medium wrap-break-word">{item().note}</p>
                    <Show when={item().batchId}>
                      <Chip size="sm">Batch</Chip>
                    </Show>
                  </div>
                  <p class="truncate text-xs text-muted">
                    {[item().screen, item().route, item().target].filter(Boolean).join(" · ")}
                  </p>
                  <p class="truncate text-xs text-muted tabular-nums">
                    {[
                      item().build,
                      item().device,
                      item().accountName,
                      dateTime(item().createdAt),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
                <div class="flex shrink-0 items-center gap-1">
                  <CopyButton text={formatProblemsMarkdown([item()])} label="Copy Markdown" />
                  <Button
                    size="sm"
                    variant="ghost"
                    label="Dismiss"
                    disabled={remove.isPending}
                    onClick={() => remove.mutate(item().id)}
                  >
                    <Icon of={X} />
                  </Button>
                </div>
              </div>
            )}
          </For>
        </Group>
      </Show>
      <Confirm
        open={clearing()}
        onOpenChange={setClearing}
        title="Clear All Problem Reports"
        action="Clear All"
        danger
        onConfirm={() => clear.mutate()}
      >
        <p>Every open problem report is removed from the triage list.</p>
      </Confirm>
    </>
  );
}
