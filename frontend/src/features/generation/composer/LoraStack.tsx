import {
  ActionIcon,
  Chip,
  Group,
  ScrollArea,
  Scroller,
  Stack,
  Switch,
  Text,
  Tooltip,
} from "@mantine/core";

import { iconSizes } from "../../../theme";
import { PopupHeading } from "../../../ui/ChipPopup";
import { EmptyState } from "../../../ui/EmptyState";
import { icons } from "../../../ui/icons";
import { OrderedItems } from "../../../ui/OrderedItems";
import { usePhone } from "../../../ui/usePhone";
import { StackCount } from "../Picker";
import { StrengthControl } from "../StrengthControl";
import { type Lora, setDraft, useDraft } from "./draft";
import { maxLoras, strengthOf } from "./loraActions";
import { loraTitle } from "./LoraChoices";
import type { LoraInfo } from "./loraData";
import { loraTriggers } from "./request";

import classes from "./Loras.module.css";

const update = (loras: Lora[]) => setDraft((draft) => ({ ...draft, loras }));

/**
 * The chosen LoRAs in order. Desktop heads its column Stack with the enabled count; the phone
 * sheet is the stack itself.
 */
export function LoraStack({
  offered,
  catalogue,
}: {
  offered: string[];
  catalogue: Map<string, LoraInfo>;
}) {
  const phone = usePhone();
  const loras = useDraft((draft) => draft.loras);
  const enabled = loras.filter((lora) => lora.enabled && offered.includes(lora.name)).length;
  const change = (name: string, patch: Partial<Lora>) =>
    update(loras.map((item) => (item.name === name ? { ...item, ...patch } : item)));
  return (
    <>
      {!phone && (
        <PopupHeading
          title="Stack"
          detail={<StackCount active={enabled} capacity={maxLoras} noun="LoRAs" />}
        />
      )}
      {!loras.length ? (
        <EmptyState fill>Choose LoRAs.</EmptyState>
      ) : (
        <ScrollArea className={classes.stack}>
          <Stack gap="xs">
            {enabled > maxLoras && (
              <Text size="xs" c="yellow">
                This model takes up to {maxLoras} enabled LoRAs. Disable or remove the extras.
              </Text>
            )}
            <OrderedItems
              kind="loras"
              items={loras}
              identity={(lora) => lora.name}
              label={(lora) => loraTitle(lora.name, catalogue.get(lora.name))}
              onChange={update}
            >
              {(lora) => (
                <StackEntry
                  lora={lora}
                  info={catalogue.get(lora.name)}
                  available={offered.includes(lora.name)}
                  onChange={(patch) => change(lora.name, patch)}
                  onRemove={() => update(loras.filter((item) => item.name !== lora.name))}
                />
              )}
            </OrderedItems>
          </Stack>
        </ScrollArea>
      )}
    </>
  );
}

function StackEntry({
  lora,
  info,
  available,
  onChange,
  onRemove,
}: {
  lora: Lora;
  info?: LoraInfo;
  available: boolean;
  onChange: (patch: Partial<Lora>) => void;
  onRemove: () => void;
}) {
  const title = loraTitle(lora.name, info);
  const { max, min, start, step } = strengthOf(info);
  const enabled = available && lora.enabled;
  // Chosen trigger words join the prompt as the run is sent; the typed prompt never changes.
  const words = info?.triggers ?? [];
  const chosen = loraTriggers(lora, words);
  return (
    <Stack gap="2xs" className={classes.entry} data-disabled={!enabled || undefined}>
      <Group gap="xs" wrap="nowrap">
        <Group gap="2xs" wrap="nowrap" className={classes.heading}>
          <Switch
            classNames={{
              body: classes.enable,
              labelWrapper: classes.enable,
              root: classes.enable,
            }}
            label={
              <Text size="sm" fw={500} truncate>
                {title}
              </Text>
            }
            aria-label={`Enable ${title}`}
            checked={enabled}
            disabled={!available}
            onChange={(event) => onChange({ enabled: event.currentTarget.checked })}
          />
          {info?.source && (
            <Tooltip label="View Source">
              <ActionIcon
                component="a"
                href={info.source}
                target="_blank"
                rel="noopener noreferrer"
                size="sm"
                variant="subtle"
                color="gray"
                aria-label={`View Source for ${title}`}
              >
                <icons.external size={iconSizes.sm} />
              </ActionIcon>
            </Tooltip>
          )}
        </Group>
        <Tooltip label="Remove">
          <ActionIcon
            variant="subtle"
            color="gray"
            aria-label={`Remove ${title}`}
            onClick={onRemove}
          >
            <icons.clear />
          </ActionIcon>
        </Tooltip>
      </Group>
      {!available && (
        <Text size="xs" c="dimmed">
          Unavailable on this model.
        </Text>
      )}
      <Stack gap="2xs" className={classes.details}>
        <StrengthControl
          label={`${title} Strength`}
          value={lora.strength}
          min={min}
          max={max}
          step={step}
          mark={start}
          disabled={!available}
          onChange={(strength) => onChange({ strength })}
        />
        {enabled && (lora.strength < min || lora.strength > max) && (
          <Text size="xs" c="red">
            {title} supports strength {min} to {max}.
          </Text>
        )}
        {words.length > 0 && (
          <Chip.Group
            multiple
            value={chosen}
            onChange={(picked) => {
              if (!enabled) return;
              const next = words.filter((word) => picked.includes(word));
              onChange({
                triggers: next.length === words.length ? true : next.length ? next : false,
              });
            }}
          >
            <Scroller controlSize={28} edgeGradientColor="transparent">
              <Group gap="xs" wrap="nowrap" role="group" aria-label={`${title} Trigger Words`}>
                <Text size="xs" c="dimmed" style={{ whiteSpace: "nowrap" }}>
                  Trigger Words
                </Text>
                {words.map((word) => (
                  <Chip key={word} value={word} size="xs" variant="light" disabled={!enabled}>
                    {word}
                  </Chip>
                ))}
              </Group>
            </Scroller>
          </Chip.Group>
        )}
        {(info?.range || info?.description) && (
          <Text size="xs" c="dimmed" lineClamp={2}>
            {info.range && (
              <Text span inherit fw={500}>
                Suggested {info.range[0]} to {info.range[1]}
                {info.strength !== undefined && `, default ${info.strength}`}
              </Text>
            )}
            {info.range && info.description && " · "}
            {info.description}
          </Text>
        )}
      </Stack>
    </Stack>
  );
}
