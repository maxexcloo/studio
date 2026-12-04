import { Spaces } from "@/core";
import { withViewer } from "@/plugins/gallery/viewer/withViewer";

import ViewerA from "./Viewer";

const plugins = withViewer(ViewerA);

export default function ConceptA() {
  return <Spaces initial="gallery" plugins={plugins} />;
}
