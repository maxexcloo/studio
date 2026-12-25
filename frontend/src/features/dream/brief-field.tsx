import { writeBrief } from "../../queries/dream-projects";
import { hasPlugin, useMe } from "../../queries/settings";
import { WrittenArea } from "../../ui/written-area";

/** One text of a project's brief, which Studio writes from the project's name and Brief. */
export function BriefField(props: {
  field: "description" | "styles" | "avoid";
  label: string;
  name: string;
  brief: string;
  value: string;
  onChange: (value: string) => void;
  rows: number;
  placeholder: string;
}) {
  const me = useMe();
  const write = async () => {
    const sent = { name: props.name, brief: props.brief, value: props.value };
    const text = await writeBrief(props.field, sent);
    return props.name === sent.name ? text : undefined;
  };
  return (
    <WrittenArea
      label={props.label}
      value={props.value}
      onChange={props.onChange}
      rows={props.rows}
      placeholder={props.placeholder}
      write={hasPlugin(me, "chat") ? write : undefined}
      disabled={!(props.name.trim() || props.brief.trim() || props.value.trim())}
    />
  );
}
