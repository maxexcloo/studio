import { useState } from "react";

import {
  Field,
  FormGroup,
  FormRow,
  Icon,
  Media,
  SearchField,
  Segmented,
  Slider,
  Switch,
  Table,
  type TableColumn,
} from "@/kit";
import { catalogue, type MediaItem } from "@/media/catalogue";

import { KitSection } from "./KitSection";

const COLUMNS: TableColumn<MediaItem>[] = [
  { id: "title", isRowHeader: true, label: "Title" },
  { id: "kind", label: "Kind" },
  { align: "end", id: "width", label: "Width" },
  { align: "end", id: "height", label: "Height" },
];

const ASPECTS = [
  { id: "square", label: "Square" },
  { id: "portrait", label: "Portrait" },
  { id: "landscape", label: "Landscape" },
];

/** Form controls: fields, search, segmented control, slider, rows and table. */
export default function KitControls() {
  const [aspect, setAspect] = useState("square");
  const [steps, setSteps] = useState(28);
  const [model, setModel] = useState("aurora");
  const [query, setQuery] = useState("");
  const rows = catalogue.filter((item) => item.title.toLowerCase().includes(query.toLowerCase()));

  return (
    <>
      <KitSection title="Fields">
        <Field description="Used in shared links." label="Display Name" placeholder="Your name" />
        <Field
          description="Leave empty for a random seed."
          label="Seed"
          placeholder="Random"
          validate={(value) => (value && !/^\d+$/.test(value) ? "A seed is a whole number." : null)}
        />
        <Field label="Negative Prompt" multiline placeholder="Things to avoid" />
        <SearchField label="Search Media" onChange={setQuery} placeholder="Search" value={query} />
      </KitSection>

      <KitSection title="Choices">
        <Segmented label="Aspect Ratio" onChange={setAspect} segments={ASPECTS} value={aspect} />
        <Slider label="Steps" maxValue={60} minValue={1} onChange={setSteps} value={steps} />
        <FormGroup
          footer="Rows: leading icon or thumbnail, selection, navigation, value, switch."
          title="Rows"
        >
          {[
            { id: "aurora", item: catalogue[0], label: "Aurora XL" },
            { id: "drift", item: catalogue[6], label: "Drift Motion" },
          ].map((option) => (
            <FormRow
              detail="Sample model"
              isSelected={model === option.id}
              key={option.id}
              label={option.label}
              leading={option.item && <Media item={option.item} />}
              onPress={() => setModel(option.id)}
            />
          ))}
          <FormRow label="Account" leading={<Icon name="person" />} onPress={() => undefined} />
          <FormRow label="Aspect Ratio">3:2</FormRow>
          <Switch description="Reuse the seed for every variation." label="Keep Seed" />
        </FormGroup>
      </KitSection>

      <KitSection title="Table">
        <Table columns={COLUMNS} label="Sample Media" rows={rows.slice(0, 6)} />
      </KitSection>
    </>
  );
}
