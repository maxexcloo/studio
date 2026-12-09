import { toast } from "solid-sonner";
import { createQueryClient } from "studio-web/core";

/**
 * studio-web's client: events keep the cache fresh, so nothing goes stale on a timer. Failed changes
 * report once as a toast, unless the mutation sets `meta: { inlineError: true }` because its form
 * shows the error in place.
 */
export const queryClient = createQueryClient((error) => toast.error(error.message));
