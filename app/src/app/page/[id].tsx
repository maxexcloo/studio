import { lazyScreen } from "@/components/lazyScreen";

export default lazyScreen(() => import("@/components/PageScreen"));
