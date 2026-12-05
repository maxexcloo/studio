// One query cache and one account event stream for the whole app.
import { createQueryClient, startSync } from "studio-web";

export const queryClient = createQueryClient();
export const sync = startSync(queryClient);
