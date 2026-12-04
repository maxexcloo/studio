import { Spaces } from "@/core";

import { withViewer } from "../a/gallery";
import ViewerC from "./Viewer";

const plugins = withViewer(ViewerC);

export default function ConceptC() {
  return <Spaces initial="gallery" plugins={plugins} />;
}
