// The Library or Settings page last open, so each reopens there on this browser.
const key = (pages: string) => `studio-last-page-${pages}`;

export const lastPage = (pages: string) => localStorage.getItem(key(pages)) ?? undefined;
export const rememberPage = (pages: string, id: string) => localStorage.setItem(key(pages), id);
