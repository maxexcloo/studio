// Dream Policy: every account's daily limits, delays and unseen limit, the hard ceiling and the
// override. Numbers are typed, so changes collect until Save.
import { useDraft } from "@/data/admin";
import { type Policy, useDreamPolicy } from "@/data/studioAdmin";
import { Empty } from "@/ui/Empty";
import { notify } from "@/ui/feedback";
import { FormView } from "@/ui/Form";
import { Loading } from "@/ui/Loading";
import type { Field } from "@/ui/types";

type Numbers = {
  [K in keyof Policy]: Policy[K] extends number ? K : never;
}[keyof Policy];

const OVERRIDES = [
  { label: "Each Account", value: "" },
  { label: "On", value: "on" },
  { label: "Off", value: "off" },
];

function Form({ policy }: { policy: Policy }) {
  const { save } = useDreamPolicy();
  const draft = useDraft(policy);
  const value = draft.value;
  const number = (key: Numbers, label: string, max: number): Field => ({
    id: key,
    kind: "text",
    label,
    numeric: true,
    onChange: (text) => {
      const parsed = Number(text);
      if (text.trim() !== "" && Number.isInteger(parsed) && parsed >= 0 && parsed <= max)
        draft.change({ [key]: parsed });
    },
    placeholder: "0",
    value: String(value[key]),
  });
  const submit = () =>
    save.mutate(value, {
      onSuccess: () => {
        draft.reset();
        notify("Saved", "success");
      },
    });

  return (
    <FormView
      sections={[
        {
          fields: [
            {
              id: "override",
              kind: "choice",
              label: "Dream",
              onChange: (override) => draft.change({ override }),
              options: OVERRIDES,
              style: "segmented",
              value: value.override,
            },
          ],
          footer: "On or Off decides for every account; Each Account leaves it to them.",
          id: "override",
        },
        {
          fields: [
            number("imageLimit", "Images per Day", 10000),
            number("videoLimit", "Videos per Day", 10000),
            number("unseenLimit", "Unseen Cards", 2000),
            {
              description: "Reset Limit cannot pass the daily limits.",
              id: "ceiling",
              kind: "toggle",
              label: "Hard Ceiling",
              onChange: (hardCeiling) => draft.change({ hardCeiling }),
              value: value.hardCeiling,
            },
          ],
          footer:
            "Each account's own limits stay at or under these. Dream pauses once this many cards wait unseen; 0 never pauses.",
          id: "limits",
          title: "Limits",
        },
        {
          fields: [
            number("imageIdleMinutes", "Images After Own Work", 120),
            number("videoIdleMinutes", "Videos After Own Work", 120),
            number("imageSwitchMinutes", "Before Switching Models", 120),
          ],
          footer:
            "Minutes Dream waits after an account's own work, and after Radiance last worked before loading another image model.",
          id: "delays",
          title: "Delays",
        },
        {
          fields: [
            {
              action: {
                disabled: !draft.dirty || save.isPending,
                key: "save",
                onPress: submit,
                title: "Save",
              },
              id: "save",
              kind: "button",
            },
          ],
          id: "save",
        },
      ]}
    />
  );
}

export default function DreamPolicy() {
  const { current } = useDreamPolicy();
  if (current.isError)
    return (
      <Empty
        action={{ key: "retry", onPress: () => void current.refetch(), title: "Retry" }}
        failed
        title="Dream Policy could not load."
      />
    );
  return current.data ? <Form policy={current.data} /> : <Loading />;
}
