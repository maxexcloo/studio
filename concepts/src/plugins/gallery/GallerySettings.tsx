import { FormGroup, FormRow, Switch } from "@/kit";

/** Placeholder settings section. */
export default function GallerySettings() {
  return (
    <FormGroup
      footer="Placeholder: the real section covers storage, sync and sharing."
      title="Gallery"
    >
      <Switch isSelected label="Autoplay Videos" />
      <FormRow detail="Sample data" label="Items">
        60 images, 3 videos
      </FormRow>
    </FormGroup>
  );
}
