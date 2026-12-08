import { Badge, Tooltip } from "@mantine/core";
import type { MediaAIMetadata } from "studio-web/types";

import { iconSizes } from "../../theme";
import { DetailSection, DetailTable, DetailText } from "../../ui/DetailSection";
import { icons } from "../../ui/icons";

/** Which tool an image's embedded generation metadata says made it. */
export function AIMetadataBadge({ metadata }: { metadata?: MediaAIMetadata | null }) {
  if (!metadata) return null;
  return (
    <Tooltip label="Carries its generation settings, which Import keeps">
      <Badge
        variant="light"
        w="fit-content"
        leftSection={<icons.assistant size={iconSizes.xs} />}
        aria-label={`Generation metadata from ${metadata.tool}`}
      >
        {metadata.tool}
      </Badge>
    </Tooltip>
  );
}

/** What an image's generation metadata says: its prompt, negative prompt, model and seed. */
export function AIMetadataDetails({ metadata }: { metadata: MediaAIMetadata }) {
  return (
    <>
      {metadata.prompt && (
        <DetailSection title="Prompt" copy={metadata.prompt}>
          <DetailText>{metadata.prompt}</DetailText>
        </DetailSection>
      )}
      {metadata.negative && (
        <DetailSection title="Negative Prompt" copy={metadata.negative}>
          <DetailText>{metadata.negative}</DetailText>
        </DetailSection>
      )}
      <DetailTable
        title="Generation"
        rows={[
          ["Made With", metadata.tool],
          ["Model", metadata.model],
          ["Seed", metadata.seed],
        ]}
      />
    </>
  );
}
