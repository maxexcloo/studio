import { Select, Text } from "@mantine/core";

import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { useAccess } from "../generation/composer/access";
import { useStyles } from "../generation/composer/assistData";

const description = "Dream animates liked images when videos are enabled.";

/**
 * The motion Dream gives the project's animated images: Automatic, or a Library animation theme,
 * stored as the theme's instruction since Dream reads it as the motion. Shown, or chosen when
 * `onChange` is given.
 */
export function ProjectAnimation({
  theme = "",
  onChange,
}: {
  theme?: string;
  onChange?: (theme: string | undefined) => void;
}) {
  const { library } = useAccess();
  const themes = useStyles("animate", library)
    .filter((style) => !style.modifier)
    .map((style) => ({ value: style.instruction, label: style.name }));
  const known = themes.find(({ value }) => value === theme);
  return (
    <SettingGroup title="Animation">
      <SettingRow label="Theme" description={description} wide={Boolean(onChange)}>
        {onChange ? (
          <Select
            aria-label="Animation Theme"
            data={[
              { value: "", label: "Automatic" },
              ...themes,
              ...(theme && !known
                ? [{ value: theme, label: "Unavailable Theme", disabled: true }]
                : []),
            ]}
            value={theme}
            allowDeselect={false}
            comboboxProps={{ withinPortal: false }}
            onChange={(value) => onChange(value || undefined)}
            flex={1}
          />
        ) : (
          <Text size="sm">{theme ? (known?.label ?? "Unavailable Theme") : "Automatic"}</Text>
        )}
      </SettingRow>
    </SettingGroup>
  );
}
