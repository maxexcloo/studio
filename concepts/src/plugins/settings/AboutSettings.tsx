import { FormGroup, FormRow } from "@/kit";

/** Placeholder About section: licence and credits. */
export default function AboutSettings() {
  return (
    <FormGroup
      footer="Studio is a hard fork of HEISS UI; MIT notices are kept in NOTICE."
      title="About"
    >
      <FormRow label="Licence">AGPL-3.0</FormRow>
      <FormRow detail="HEISS UI, J-AI Studio, MantineHub" label="Credits" />
    </FormGroup>
  );
}
