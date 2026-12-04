import { Spaces } from "@/core";
import { withViewer } from "@/plugins/gallery/viewer/withViewer";

import ViewerB from "./Viewer";

const plugins = withViewer(ViewerB);

export default function ConceptB() {
  return <Spaces initial="gallery" plugins={plugins} />;
}
