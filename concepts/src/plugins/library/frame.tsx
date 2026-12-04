import { Button } from "@/kit";

/** Cancel and Save for a text edit; Save stays disabled until something changed. */
export function editActions(dirty: boolean, onCancel: () => void, onSave: () => void) {
  return {
    actions: (
      <Button isDisabled={!dirty} onPress={onSave} variant="primary">
        Save
      </Button>
    ),
    back: onCancel,
    leading: (
      <Button onPress={onCancel} variant="plain">
        Cancel
      </Button>
    ),
  };
}
