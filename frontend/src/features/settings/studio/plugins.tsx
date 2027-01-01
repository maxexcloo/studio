import { Placed } from "../../config/placed";

/** Plugins: which run, each linking to its page, and what an off one can't start without. A value in studio.yaml wins and shows locked. */
export default function Plugins() {
  return <Placed section="plugins" />;
}
