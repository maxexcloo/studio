// The web app is served by Studio itself, so requests use the page's origin and session cookie.
export const origin = "";

export const platformFetch: typeof fetch = (input, init) => fetch(input, init);

/** The cookie belongs to the page, so a new session arrives with a new page load. */
export const onSessionChange = (_listener: () => void) => () => {};

/** An image source for a Studio path, such as a media file or a job preview. */
export const mediaSource = (path: string) => ({ uri: path });
