// Drafts members propose for shared Library kinds, waiting for an administrator: each opens a menu
// to accept it into the Library or decline it. Studio's events keep the list current.
import { kindNames } from "@/data/library";
import { useDecide, useProposals } from "@/data/libraryHistory";
import { dateLabel } from "@/data/settings";
import { FormView } from "@/ui/Form";
import type { Field } from "@/ui/types";

export default function Approvals() {
  const proposals = useProposals(true);
  const decide = useDecide();
  const rows: Field[] = (proposals.data ?? []).map((proposal) => {
    const { entry } = proposal;
    const choose = (decision: "accept" | "decline") => () =>
      decide.mutate({ decision, id: proposal.id, version: proposal.version });
    return {
      actions: [
        { disabled: decide.isPending, key: "accept", onPress: choose("accept"), title: "Accept" },
        {
          destructive: true,
          disabled: decide.isPending,
          key: "decline",
          onPress: choose("decline"),
          title: "Decline",
        },
      ],
      id: proposal.id,
      kind: "menu",
      label: `${entry.name || entry.id} · ${kindNames(entry.kind).noun}, ${dateLabel(proposal.createdAt)}`,
    };
  });
  const footer = proposals.isError
    ? "Drafts could not load."
    : proposals.isSuccess && rows.length === 0
      ? "No drafts are waiting."
      : undefined;
  return <FormView sections={[{ fields: rows, footer, id: "approvals" }]} />;
}
