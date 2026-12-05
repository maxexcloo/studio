// One query cache and one account event stream for the whole app. A failed change shows the one
// failure notice: a native alert on iPhone, a toast on the web.
import { createQueryClient, startSync } from "studio-web";

import { notify } from "@/ui/feedback";

export const queryClient = createQueryClient((error) => notify(error.message, "warning"));
export const sync = startSync(queryClient);
