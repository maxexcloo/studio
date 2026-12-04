import { Button, navigate } from "@/kit";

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

/** Replaces the given query keys (undefined removes one) on the URL as it is now. */
export function setParams(next: Record<string, string | undefined>) {
  const query = new URLSearchParams(location.search);
  for (const [key, value] of Object.entries(next)) {
    if (value === undefined) query.delete(key);
    else query.set(key, value);
  }
  const search = query.toString();
  navigate(search ? `${location.pathname}?${search}` : location.pathname, { replace: true });
}
