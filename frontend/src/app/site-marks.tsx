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
