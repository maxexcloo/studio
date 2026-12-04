import { Field, FormGroup, FormRow, Stack } from "@/kit";

/** Placeholder settings section. */
export default function GeneralSettings() {
  return (
    <Stack gap={6}>
      <Field
        description="Shown in chat and on shared links."
        label="Display Name"
        placeholder="Your name"
      />
      <FormGroup footer="Appearance follows the system light or dark setting." title="General">
        <FormRow label="Appearance">System</FormRow>
        <FormRow label="Language">English (Australia)</FormRow>
      </FormGroup>
    </Stack>
  );
}
