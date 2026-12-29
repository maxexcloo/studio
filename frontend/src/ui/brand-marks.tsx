/** The square marks of the outside sites Studio browses (their apple-touch icons), sized like an icon. */
export const CivitaiMark = () => <img src="/brands/civitai.png" alt="" class="icon shrink-0" />;

export const RedditMark = () => <img src="/brands/reddit.png" alt="" class="icon shrink-0" />;

/** Civitai's wordmark from its own header, its letters in the text colour as there. */
export const CivitaiLogo = (props: { class?: string }) => (
  <svg viewBox="0 0 107 22.7" class={props.class} aria-hidden="true">
    <path
      fill="currentColor"
      d="M20.8 1.7H3.7L1.5 4.1v15l2.3 2.3h17.1v-5.2H6.7V7h14.1V1.7zM76.1 1.7H56.6V7h7.2v14.3H69V7h7C76 7 76.1 1.7 76.1 1.7zM23.2 1.8v19.5h5.2V1.8zM30.8 1.8v19.5h7.6l8.3-8.3V1.8h-5.2v8.3l-5.4 6V1.8zM49.1 1.8v19.5h5.2V1.8z"
    />
    <path
      fill="#1971c2"
      d="M100.3 1.8v19.5h5.2V1.8zM95.6 1.8H80.8l-2.3 2.3v17.2h5.2v-7.1h8.9v7.1h5.2V4.1zM92.7 8.9h-8.9V7h8.9zM46.7 16.2v5.1h-5.1"
    />
  </svg>
);

/** Reddit's lockup from its brand page, in its own orange. */
export const RedditLogo = (props: { class?: string }) => (
  <img src="/brands/reddit-logo.svg" alt="" class={props.class} />
);

/** Studio's "S." mark, the shape of `public/icon.svg`, all in the text colour. */
export function Mark(props: { class?: string }) {
  return (
    <svg viewBox="16 16 36 32" class={props.class} aria-hidden="true">
      <path
        fill="currentColor"
        d="M29.63 48Q25.82 48 23.05 46.66Q20.28 45.33 18.71 42.93Q17.13 40.54 16.89 37.33L22.58 37.02Q22.85 39 23.73 40.38Q24.61 41.76 26.1 42.46Q27.59 43.17 29.72 43.17Q31.53 43.17 32.8 42.72Q34.06 42.27 34.73 41.38Q35.4 40.5 35.4 39.2Q35.4 38.02 34.84 37.11Q34.27 36.2 32.67 35.45Q31.07 34.69 27.94 33.96Q24.14 33.07 21.85 31.97Q19.56 30.86 18.53 29.21Q17.5 27.55 17.5 25.06Q17.5 22.37 18.83 20.33Q20.15 18.29 22.63 17.14Q25.1 16 28.54 16Q32.2 16 34.75 17.32Q37.31 18.63 38.77 20.92Q40.24 23.2 40.57 26.16L34.91 26.45Q34.72 24.77 33.92 23.51Q33.12 22.24 31.76 21.54Q30.4 20.83 28.46 20.83Q26.02 20.83 24.62 21.94Q23.21 23.05 23.21 24.85Q23.21 26.08 23.81 26.9Q24.41 27.71 25.9 28.31Q27.4 28.91 30.13 29.54Q34.24 30.42 36.65 31.75Q39.07 33.07 40.09 34.85Q41.11 36.62 41.11 38.91Q41.11 41.7 39.69 43.75Q38.26 45.8 35.68 46.9Q33.11 48 29.63 48Z"
      />
      <circle cx="48" cy="44" r="4" fill="currentColor" />
    </svg>
  );
}
