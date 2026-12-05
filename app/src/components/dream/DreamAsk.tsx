// Questions about a Dream card, answered by Radiance chat in a sheet.
import { useEffect, useEffectEvent, useState } from "react";
import { StyleSheet, View } from "react-native";
import type { DreamCard } from "studio-web";

import { type AskTurn, useAskCard } from "@/data/dream";
import { useModelLoading } from "@/data/modelLoading";
import { Bubble } from "@/ui/Bubble";
import { Button } from "@/ui/Button";
import { Caption } from "@/ui/Caption";
import { prompt } from "@/ui/feedback";
import { Loading } from "@/ui/Loading";
import { Sheet } from "@/ui/Sheet";

export type DreamAskProps = { card: DreamCard; onClose: () => void; question: string };

export default function DreamAsk({ card, onClose, question }: DreamAskProps) {
  const ask = useAskCard(card);
  const loading = useModelLoading(ask);
  // The sheet mounts once per question from the menu, which starts a fresh conversation.
  const [turns, setTurns] = useState<AskTurn[]>(() => [{ content: question, role: "user" }]);

  /**
   * Asks with the conversation before this question; the answer joins it when it arrives. A failed
   * question leaves the conversation, so it is never sent back as history without an answer.
   */
  const run = (history: AskTurn[], text: string) =>
    ask.mutate(
      { history, question: text },
      {
        onError: () => setTurns(history),
        onSuccess: ({ answer }) =>
          setTurns((current) => [...current, { content: answer, role: "assistant" }]),
      },
    );
  const start = useEffectEvent(() => run([], question));
  useEffect(() => start(), []);

  const followUp = async () => {
    const text = await prompt({ confirm: "Ask", placeholder: "Ask about this card", title: "Ask" });
    if (!text?.trim()) return;
    setTurns([...turns, { content: text.trim(), role: "user" }]);
    run(turns, text.trim());
  };

  return (
    <Sheet onClose={onClose} open title="Ask About This Card">
      <View style={styles.body}>
        {turns.map((turn, index) => (
          <Bubble key={index} from={turn.role} text={turn.content} />
        ))}
        {ask.isPending && <Loading />}
        {loading && <Caption text={loading} />}
        <Button disabled={ask.isPending} label="Ask Another…" onPress={() => void followUp()} />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: 12, padding: 16 },
});
