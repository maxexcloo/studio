import { ActionIcon, Button, Text } from "@mantine/core";
import { ChevronDown } from "lucide-react";
import { memo, useState } from "react";
import { useAccess } from "studio-web";

import { iconSizes } from "../../../theme";
import { ChipPopup } from "../../../ui/ChipPopup";
import { icons } from "../../../ui/icons";
import { usePhone } from "../../../ui/usePhone";
import { useRemembered } from "../../auth/useRemembered";
import { chipProps } from "../chip";
import { ChipContent, usePickerChoices } from "../Picker";
import { setDraft, useDraft } from "./draft";
import { useSuggestLoras } from "./loraActions";
import { type LoraBrowsing, LoraChoices, type LoraSort, loraTitle } from "./LoraChoices";
import { useLoraCatalogue, useLoraRatings, useModelLoras } from "./loraData";
import { LoraStack } from "./LoraStack";
import { useComposerProfile } from "./profile";

/**
 * The LoRAs chip, while the model offers LoRAs or the stack holds some: the model's LoRAs to
 * choose from beside the stack (desktop), or the stack with a nested Add sheet (phones).
 */
export const LorasChip = memo(function LorasChip() {
  const phone = usePhone();
  const access = useAccess();
  const { profile } = useComposerProfile();
  const loras = useDraft((draft) => draft.loras);
  const emptyPrompt = useDraft((draft) => !draft.prompt.trim());
  const model = profile?.loras && !profile.cloud ? profile.id : undefined;
  const list = useModelLoras(model);
  const offered = list.ids.map((each) => each.id);
  const catalogue = useLoraCatalogue(access.loras && (loras.length > 0 || offered.length > 0));
  const ratings = useLoraRatings();
  const suggestions = useSuggestLoras(model, offered);
  const [opened, setOpened] = useState(false);
  const [adding, setAdding] = usePickerChoices(phone && opened, !loras.length);
  const [sort, setSort] = useRemembered<LoraSort>("lora-sort", "rating");
  const [browsing, setBrowsing] = useState<Omit<LoraBrowsing, "sort">>({ family: null, query: "" });
  // While the model's list loads, the chip holds its place greyed out rather than appearing later;
  // a list that failed keeps it, to say so.
  if (!access.loras || (!loras.length && !offered.length && !list.isPending && !list.error))
    return null;
  const unavailable = loras.filter((lora) => !offered.includes(lora.name));
  const title = (name: string) => loraTitle(name, catalogue.get(name));
  const trigger = (
    <Button
      {...chipProps}
      aria-label="Choose LoRAs"
      aria-description={
        unavailable.length
          ? `Unavailable on this model: ${unavailable.map((lora) => title(lora.name)).join(", ")}`
          : undefined
      }
      aria-expanded={opened}
      disabled={!loras.length && !offered.length && !list.error}
      rightSection={<ChevronDown size={iconSizes.sm} />}
      onClick={() => setOpened(!opened)}
    >
      <ChipContent
        label={unavailable.length ? `LoRAs · ${unavailable.length} Unavailable` : "LoRAs"}
        icon={icons.loras}
        items={loras.map((lora) => ({
          key: lora.name,
          label: title(lora.name),
          off: !lora.enabled || !offered.includes(lora.name),
        }))}
      />
    </Button>
  );
  const suggest = suggestions.available && (
    <ActionIcon
      variant="subtle"
      color="gray"
      aria-label="Suggest LoRAs"
      disabled={suggestions.disabled || emptyPrompt}
      onClick={suggestions.run}
    >
      <icons.assistant />
    </ActionIcon>
  );
  const feedback = suggestions.feedback && (
    <Text
      role={suggestions.feedback.error ? "alert" : "status"}
      size="sm"
      c={suggestions.feedback.error ? "red" : "dimmed"}
    >
      {suggestions.feedback.message}
    </Text>
  );
  const choices = (
    <LoraChoices
      model={model}
      family={profile?.family}
      offered={list.ids}
      catalogue={catalogue}
      ratings={ratings}
      pending={list.isPending}
      error={list.error}
      browsing={{ ...browsing, sort }}
      onBrowse={({ sort: next, ...patch }) => {
        if (next) setSort(next);
        setBrowsing((last) => ({ ...last, ...patch }));
      }}
    />
  );
  const stack = <LoraStack offered={offered} catalogue={catalogue} />;
  const clear = {
    clearDisabled: !loras.length,
    onClear: () => setDraft((draft) => ({ ...draft, loras: [] })),
  };
  if (phone)
    return (
      <ChipPopup
        title="LoRAs"
        opened={opened}
        onOpenedChange={setOpened}
        trap={!adding}
        target={trigger}
        {...clear}
        leading={
          <ChipPopup
            title="Add LoRAs"
            detail={suggest}
            opened={opened && adding}
            onOpenedChange={setAdding}
            target={
              <Button
                variant="default"
                aria-label="Add LoRAs"
                aria-expanded={opened && adding}
                onClick={() => setAdding(true)}
              >
                Add
              </Button>
            }
          >
            {feedback}
            {choices}
          </ChipPopup>
        }
      >
        {!adding && feedback}
        {stack}
      </ChipPopup>
    );
  return (
    <ChipPopup
      title="LoRAs"
      detail={suggest}
      wide
      opened={opened}
      onOpenedChange={setOpened}
      target={trigger}
      aside={stack}
      {...clear}
    >
      {feedback}
      {choices}
    </ChipPopup>
  );
});
