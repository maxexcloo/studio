import { type Navigator, useNavigate } from "@solidjs/router";

// Studio's pages render outside the router's routes, where asking it for a navigator throws and
// catches inside it each time: a long chat's cards paid that hundreds of times. Every navigation
// is to an absolute address, so one navigator serves them all.
let navigator: Navigator | undefined;
/** The app's navigator, asked of the router once. */
export const useAppNavigate = () => (navigator ??= useNavigate());
