import { FormGroup, FormRow, Icon, State } from "@/kit";
import { useAllRecords } from "@/plugins/library/store";

import { SEARCH_TERMS } from "../plugins";
import type { Section } from "../sections";

type ResultsProps = {
  onSelect: (section: string, record?: string) => void;
  query: string;
  sections: Section[];
};

/** One search across every section and record, whichever tab they live in. */
export function Results({ onSelect, query, sections }: ResultsProps) {
  const records = useAllRecords();
  const needle = query.trim().toLowerCase();
  const matches = (text: string) => text.toLowerCase().includes(needle);
  const found = sections.filter((section) =>
    matches(`${section.title} ${SEARCH_TERMS[section.id] ?? ""}`),
  );
  const hits = sections.flatMap((section) =>
    (records[section.id] ?? [])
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
              leading={section.icon && <Icon name={section.icon} />}
              onPress={() => onSelect(section.id)}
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
              onPress={() => onSelect(section.id, record.id)}
            />
          ))}
        </FormGroup>
      )}
    </>
  );
}
