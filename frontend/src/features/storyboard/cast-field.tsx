import { Labelled } from "../../ui/group";
import { CharactersChip } from "../characters/chip";

/** Which saved characters a storyboard or a shot shows. */
export const CastField = (props: {
  value: number[];
  /** The most it takes, for a whole story more than a shot. */
  most?: number;
  onChange: (ids: number[]) => void;
}) => (
  <Labelled label="Characters">
    <div class="flex">
      <CharactersChip
        field
        characters={props.value}
        most={props.most}
        onCharacters={(ids) => props.onChange(ids)}
      />
    </div>
  </Labelled>
);
