/** Copies text; callers show success in place (a check on the button), so this stays silent. */
export const copy = (text: string) => navigator.clipboard?.writeText(text).catch(() => {});
