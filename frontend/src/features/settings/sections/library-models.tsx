import { Models } from "../../library/models/models";
import { Roles } from "./models";

/** Administration › Models: the Library's models under Studio's choice for each role. */
export const LibraryModels = () => <Models roles={<Roles />} />;
