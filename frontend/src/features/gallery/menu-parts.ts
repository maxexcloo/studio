import { useLibraryItems } from "../../queries/library";

/** Reads a query's data only once it has some, so menus never wait on it. */
export const ready = <T>(q: { isSuccess: boolean; data: T | undefined }) =>
  q.isSuccess ? q.data : undefined;

/** The Library's enabled styles of one type, as the item menus offer them; modifiers apart from themes. */
export function useStyleChoices() {
  const styles = useLibraryItems(() => "styles");
  return (type: string, modifier = false) =>
    (ready(styles) ?? []).filter((t) => {
      const d = t.data as { type?: string; enabled?: boolean; modifier?: boolean };
      return d.type === type && d.enabled && !!d.modifier === modifier;
    });
}

export const instruction = (t: { data: unknown }) =>
  (t.data as { instruction: string }).instruction;
