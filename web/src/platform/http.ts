// The web app is served by Studio itself, so requests use the page's origin and session cookie.
export const origin = "";

// Reads the global at call time, so tests can stub fetch.
export const platformFetch: typeof fetch = (input, init) => fetch(input, init);
