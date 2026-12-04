import { FormGroup, FormRow, navigate, Switch } from "@/kit";
import { setDebug, useDebug } from "@/platform/environment";

export default function PrototypeSettings() {
  const debug = useDebug();
  return (
    <FormGroup
      footer="Sample data only. The overlay measures input and frame rates on this device."
      title="Prototype"
    >
      <FormRow label="Concepts" onPress={() => navigate("/concepts")} />
      <FormRow label="Kit" onPress={() => navigate("/kit")} />
      <FormRow label="Compare" onPress={() => navigate("/compare")} />
      <Switch isSelected={debug} label="Performance Overlay" onChange={setDebug} />
    </FormGroup>
  );
}
