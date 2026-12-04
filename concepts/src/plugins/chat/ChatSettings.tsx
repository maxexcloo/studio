import { FormGroup, Switch } from "@/kit";

/** Placeholder settings section. */
export default function ChatSettings() {
  return (
    <FormGroup footer="Placeholder: the real section lists chat models and memory." title="Chat">
      <Switch label="Suggest Prompts" />
      <Switch label="Remember Preferences" />
    </FormGroup>
  );
}
