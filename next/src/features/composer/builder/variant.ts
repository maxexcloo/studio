// Prototype switch: `?composer=a|b|c` picks a prompt builder for this tab. It is read when the
// dock loads, before the router drops the query on its way to /create.
const KEY = "studio:composer-variant";
const asked = new URLSearchParams(location.search).get("composer");
if (asked !== null) sessionStorage.setItem(KEY, asked);

export const variant = sessionStorage.getItem(KEY) ?? "";
