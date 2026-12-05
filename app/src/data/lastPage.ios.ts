// The Library or Settings page last open, so each reopens there while the app runs.
const open = new Map<string, string>();

export const lastPage = (pages: string) => open.get(pages);
export const rememberPage = (pages: string, id: string) => void open.set(pages, id);
