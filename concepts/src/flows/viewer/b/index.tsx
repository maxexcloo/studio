import { Spaces } from "@/core";

import { withViewer } from "../a/gallery";
import ViewerB from "./Viewer";

const plugins = withViewer(ViewerB);

export default function ConceptB() {
  return <Spaces initial="gallery" plugins={plugins} />;
}
