import { useHost } from "@/core";
import { FormGroup, Switch } from "@/kit";

/** Turns plugins on and off; their spaces, actions, tools and sections follow at once. */
export default function PluginsSettings() {
  const { plugins, setPluginEnabled } = useHost();
  return (
    <FormGroup footer="Settings itself stays on, so this list is always reachable." title="Plugins">
      {plugins
        .filter((plugin) => plugin.id !== "settings")
        .map((plugin) => (
          <Switch
            isSelected={plugin.enabled}
            key={plugin.id}
            label={plugin.title}
            onChange={(enabled: boolean) => setPluginEnabled(plugin.id, enabled)}
          />
        ))}
    </FormGroup>
  );
}
