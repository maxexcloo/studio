import { useWrites } from "../../queries/projects";
import { WrittenArea } from "../../ui/written-area";
import { writeBrief } from "./project-queries";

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
  /** Being written from elsewhere. */
  pending?: boolean;
}) {
  const writes = useWrites();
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
      write={writes() ? write : undefined}
      pending={props.pending}
      disabled={!(props.name.trim() || props.brief.trim() || props.value.trim())}
    />
  );
}
