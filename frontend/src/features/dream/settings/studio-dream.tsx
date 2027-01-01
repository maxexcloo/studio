import { Placed } from "../../config/placed";
import { DreamEstimate } from "./dream-estimate";

/** Administration › Dream: how Dream makes cards for everyone, while it runs. */
export default function StudioDream() {
  return (
    <Placed
      section="dream"
      groupOf={() => ""}
      hint={(s, value) =>
        s.key === "plugins.dream.window" ? (
          <DreamEstimate hours={value as string | undefined} hint={s.description} />
        ) : undefined
      }
    />
  );
}
