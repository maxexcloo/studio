import { Button, Group, Image, Radio, Stack, Text } from "@mantine/core";
import { useState } from "react";

import { characterViewLabels, characterViews } from "../../../../shared/characters";
import { titleCase } from "../../../../shared/titles";
import { DialogFooter } from "../../ui/ConfirmDialog";
import { profileName } from "../generation/payload";
import { CardDialog } from "./CardImages";
import {
  type CharacterCard,
  type CharacterPlacementContext,
  planCharacterPlacement,
} from "./queries";

type Plan = ReturnType<typeof planCharacterPlacement>;

type Placement = {
  card: CharacterCard;
  context: CharacterPlacementContext;
  apply: (plan: Plan) => void;
};

export function useCharacterPlacement(onLayer?: (open: boolean) => void) {
  const [pending, setPending] = useState<Placement>();
  const [referenceId, setReferenceId] = useState("");
  function choose({ card, context, apply }: Placement, review = false) {
    const first = planCharacterPlacement(
      card,
      context,
      review ? undefined : card.references[0]?.id,
    );
    if (!review && first.selected && !first.profile && !first.replaced.length) return apply(first);
    setReferenceId(first.asset?.id || "");
    setPending({ card, context, apply });
    onLayer?.(true);
  }
  function close() {
    setPending(undefined);
    onLayer?.(false);
  }
  const plan = pending && planCharacterPlacement(pending.card, pending.context, referenceId);
  return {
    choose,
    dialog: (
      <CardDialog
        opened={Boolean(pending)}
        title={pending ? `Use ${pending.card.name}` : ""}
        onClose={close}
      >
        {pending && plan && (
          <Stack gap="sm">
            <Radio.Group
              label="Reference in Composer"
              value={referenceId}
              onChange={setReferenceId}
            >
              <Stack gap="xs" pt="xs">
                {pending.card.references.map((asset, index) => {
                  const view = characterViews.find(
                    (role) => pending.card.views?.[role] === asset.id,
                  );
                  return (
                    <Radio
                      key={asset.id}
                      value={asset.id}
                      label={
                        <Group gap="xs" wrap="nowrap">
                          <Image
                            src={asset.thumbnailUrl || asset.url}
                            alt=""
                            w={48}
                            h={48}
                            radius="sm"
                          />
                          <Text size="sm">
                            {index === 0 ? "Primary Reference" : `Alternate Reference ${index}`}
                            {view && ` · ${characterViewLabels[view]}`}
                          </Text>
                        </Group>
                      }
                    />
                  );
                })}
              </Stack>
            </Radio.Group>
            {plan.profile && <Text size="sm">Switch to {profileName(plan.profile)}.</Text>}
            {plan.slot && (
              <Text size="sm">Use the {plan.slot.label || titleCase(plan.slot.id)} slot.</Text>
            )}
            {plan.replaced.map((ref) => (
              <Text key={`${ref.slot}:${ref.id}`} size="sm">
                Replace {ref.name}.
              </Text>
            ))}
            {plan.unplaced.map((ref) => (
              <Text key={`${ref.slot}:${ref.id}`} size="sm">
                {ref.name} will stay in your draft under Not Used.
              </Text>
            ))}
            {!plan.selected && (
              <Text size="sm">This model has no slot available for this reference.</Text>
            )}
            <DialogFooter onCancel={close}>
              <Button
                disabled={!plan.selected}
                onClick={() => {
                  close();
                  pending.apply(plan);
                }}
              >
                Use
              </Button>
            </DialogFooter>
          </Stack>
        )}
      </CardDialog>
    ),
  };
}
