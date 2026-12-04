import { FormGroup, FormRow, State } from "@/kit";
import type { Section } from "@/plugins/library/sections";
import { useAllRecords } from "@/plugins/library/store";
import type { Selection } from "@/plugins/settings/Split";

type ResultsProps = {
  onSelect: (selection: Selection) => void;
  query: string;
  sections: Section[];
};

/** One search across every section and record, whichever tab they live in. */
export function Results({ onSelect, query, sections }: ResultsProps) {
  const records = useAllRecords();
  const needle = query.trim().toLowerCase();
  const matches = (text: string) => text.toLowerCase().includes(needle);
  const found = sections.filter((section) => matches(section.title));
  const hits = sections.flatMap((section) =>
    (section.list ? (records[section.list] ?? []) : [])
      .filter((record) => matches(`${record.title} ${record.detail}`))
      .map((record) => ({ record, section })),
  );

  if (found.length === 0 && hits.length === 0)
    return (
      <State
        description={`Nothing in Library or Settings matches “${query.trim()}”.`}
        kind="empty"
        title="No Results"
        variant="inline"
      />
    );

  return (
    <>
      {found.length > 0 && (
        <FormGroup title="Sections">
          {found.map((section) => (
            <FormRow
              key={section.id}
              label={section.title}
              onPress={() => onSelect({ section: section.id })}
            />
          ))}
        </FormGroup>
      )}
      {hits.length > 0 && (
        <FormGroup title="Records">
          {hits.map(({ record, section }) => (
            <FormRow
              detail={`${section.title} · ${record.detail}`}
              key={`${section.id}:${record.id}`}
              label={record.title}
              onPress={() => onSelect({ open: record.id, section: section.id })}
            />
          ))}
        </FormGroup>
      )}
    </>
  );
}
