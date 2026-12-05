// A Reddit post's actions: copy one of its media into the gallery, or have a vision model write a
// prompt from its image and open it in Create. Each says why when Studio refuses.
import { importPost, recreatePost, type RedditPost } from "@/data/reddit";
import { notify } from "@/ui/feedback";

import { composeFrom } from "./compose";

const failed = (error: Error) => notify(error.message, "warning");

export const importMedia = (post: RedditPost, index: number) =>
  importPost(post.id, index).then(() => notify("Added to Gallery"), failed);

export const recreateFrom = (post: RedditPost) =>
  recreatePost(post.id).then(({ prompt }) => composeFrom(prompt), failed);
