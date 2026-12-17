import { createSignal, For, Show } from "solid-js";

import type { GalleryStatus } from "../../../api/types.gen";
import { count, timeLabel } from "../../../lib/format";
import { sortedBy } from "../../../lib/sort";
import {
  useAdmin,
  useCatchUp,
  useDeleteFailed,
  useFailed,
  useUpkeep,
} from "../../../queries/admin";
import { Button } from "../../../ui/button";
import { Confirm } from "../../../ui/confirm";
import { Empty } from "../../../ui/empty";
import { Group } from "../../../ui/group";
import { Row } from "../../../ui/row";
import { Select } from "../../../ui/select";

/** What still waits: captions and vectors only count while their pass is on. */
const left = (u: GalleryStatus) =>
  Math.max(u.captionsOn ? u.captions : 0, u.vectorsOn ? u.vectors : 0) + u.failed;
const n = (v: number) => v.toLocaleString("en-AU");

/** Gallery Upkeep: the background captions and search vectors that keep search working. */
export default function Upkeep() {
  const upkeep = useUpkeep();
  const catchUp = useCatchUp();
  return (
    <Show when={upkeep.data}>
      {(u) => (
        <Group
          title="Background Work"
          hint={`Catch Up describes what is left now, retrying what failed.${
            u().nextRun ? ` Next run at ${timeLabel(Date.parse(u().nextRun!))}.` : ""
          }`}
          action={
            <Button
              size="sm"
              variant="secondary"
              disabled={catchUp.isPending || !left(u())}
              onClick={() => catchUp.mutate()}
            >
              Catch Up
            </Button>
          }
        >
          <Row label="Captions" hint={u().captionsOn ? "Written for every new result." : "Off"}>
            <span class="text-sm text-muted tabular-nums">{n(u().captions)}</span>
          </Row>
          <Row label="Couldn't Describe">
            <span class="text-sm text-muted tabular-nums">{n(u().failed)}</span>
          </Row>
          <Row label="Search Vectors" hint={u().vectorsOn ? "Power search by description." : "Off"}>
            <span class="text-sm text-muted tabular-nums">{n(u().vectors)}</span>
          </Row>
        </Group>
      )}
    </Show>
  );
}

/** Danger Zone: removes one account's failed items, or everyone's. */
export function DangerZone() {
  const failed = useFailed();
  const admin = useAdmin();
  const remove = useDeleteFailed();
  const [confirming, setConfirming] = createSignal(false);
  const [whose, setWhose] = createSignal("");
  const name = (id: number) =>
    admin.data?.accounts?.find((a) => a.id === id)?.name ?? `Account ${id}`;
  const owners = () => sortedBy(failed.data?.owners, (o) => name(o.accountId));
  // An account cleared elsewhere falls back to everyone.
  const picked = () => failed.data?.owners?.find((o) => String(o.accountId) === whose());
  const total = () => (picked() ? picked()!.count : (failed.data?.total ?? 0));
  return (
    <>
      <Group
        title="Failed Items"
        hint="Failed generations stay in each person's queue until cleared."
      >
        <For each={owners()} fallback={<Empty>No failed items.</Empty>}>
          {(o) => (
            <Row label={name(o.accountId)}>
              <span class="text-sm text-muted tabular-nums">{count(o.count, "Failed Item")}</span>
            </Row>
          )}
        </For>
        <Show when={failed.data?.total}>
          <Row label="Whose" stack>
            <Select
              label="Whose"
              value={picked() ? whose() : ""}
              options={[
                { value: "", label: "Everyone" },
                ...owners().map((o) => ({ value: String(o.accountId), label: name(o.accountId) })),
              ]}
              onChange={setWhose}
            />
          </Row>
          <Row label="Delete Failed Items" hint="This can't be undone.">
            <Button size="sm" variant="danger" onClick={() => setConfirming(true)}>
              Delete {total()}
            </Button>
          </Row>
        </Show>
      </Group>
      <Confirm
        open={confirming()}
        onOpenChange={setConfirming}
        title="Delete Failed Items"
        action="Delete Failed Items"
        danger
        onConfirm={() => remove.mutate(picked() ? whose() : "")}
      >
        <p>
          Deletes {count(total(), "failed item")} from{" "}
          {picked() ? `${name(picked()!.accountId)}'s queue` : "every account's queue"}.
        </p>
      </Confirm>
    </>
  );
}
