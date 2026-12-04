import { concepts, FLOWS, SLOTS } from "@/flows/registry";
import { back, FormGroup, FormRow, IconButton, navigate, Stack, Surface, TopBar } from "@/kit";

/** Every flow with its concept slots; empty slots say so. */
export default function ConceptsPage() {
  return (
    <Surface
      label="Concepts"
      top={
        <TopBar
          leading={<IconButton icon="back" label="Back" onPress={() => back()} />}
          title="Concepts"
        />
      }
    >
      <Stack gap={6} measure padding={4}>
        <FormGroup
          footer="The default demo is the Spaces pager with placeholder plugins."
          title="Shell"
        >
          <FormRow
            detail="Chats, Chat, Imagine, Gallery, Dream"
            label="Spaces"
            onPress={() => navigate("/")}
          />
          <FormRow
            detail="Every component and gesture"
            label="Kit"
            onPress={() => navigate("/kit")}
          />
          <FormRow
            detail="Two concepts side by side"
            label="Compare"
            onPress={() => navigate("/compare")}
          />
        </FormGroup>
        {FLOWS.map((flow) => (
          <FormGroup key={flow.id} title={flow.title}>
            {SLOTS.map((slot) => {
              const concept = concepts.find(
                (candidate) => candidate.flow === flow.id && candidate.id === slot,
              );
              const label = `Concept ${slot.toUpperCase()}`;
              return concept ? (
                <FormRow
                  detail={concept.summary}
                  key={slot}
                  label={`${label}: ${concept.title}`}
                  onPress={() => navigate(concept.path)}
                />
              ) : (
                <FormRow detail="Not built yet" key={slot} label={label} />
              );
            })}
          </FormGroup>
        ))}
      </Stack>
    </Surface>
  );
}
