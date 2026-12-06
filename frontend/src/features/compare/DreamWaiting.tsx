import { SimpleGrid, Stack, Title } from "@mantine/core";
import { useNavigate } from "react-router";
import type { DreamCard } from "studio-web/types";

import { ComparisonCard } from "./ComparisonCard";
import { dreamComparison, dreamComparisonPath } from "./dreamComparisons";

/** Dream's comparisons waiting for a verdict, oldest first, ahead of the saved comparisons. */
export function DreamWaiting({ waiting, columns }: { waiting: DreamCard[]; columns: number }) {
  const navigate = useNavigate();
  if (!waiting.length) return null;
  return (
    <Stack component="section" gap="xs" aria-labelledby="dream-waiting">
      <Title id="dream-waiting" order={2} size="sm" fw={600}>
        Waiting From Dream
      </Title>
      <SimpleGrid cols={columns} spacing="sm" style={{ alignItems: "start" }}>
        {waiting.map((card) => (
          <ComparisonCard
            key={card.id}
            comparison={dreamComparison(card)}
            onOpen={() => void navigate(dreamComparisonPath(card.id))}
          />
        ))}
      </SimpleGrid>
    </Stack>
  );
}
