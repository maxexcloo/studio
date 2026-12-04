import { type ReactNode, useEffect, useRef } from "react";

import { IconButton, Menu, PromptBar } from "@/kit";

import { useRegistry } from "./registry";
import { useComposerSlots, useHost } from "./Spaces";

type ComposerProps = {
  label: string;
  onSubmit: (prompt: string) => void;
  options?: ReactNode;
  pending?: boolean;
  placeholder: string;
};

/** The shared composer: one prompt across spaces, with every plugin's composer tools. */
export function Composer({ label, onSubmit, options, pending, placeholder }: ComposerProps) {
  const { composerTools } = useRegistry();
  const host = useHost();
  const { prompt, setPrompt } = host;
  const slots = useComposerSlots();
  const input = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const element = input.current;
    if (!element) return;
    slots.add(element);
    return () => {
      slots.delete(element);
    };
  }, [slots]);

  const runTool = async (id: string) => {
    const tool = composerTools.find((candidate) => candidate.id === id);
    if (!tool) return;
    const { default: run } = await tool.run();
    run(host);
  };

  return (
    <PromptBar
      label={label}
      onChange={setPrompt}
      onSubmit={(value) => {
        onSubmit(value);
        setPrompt("");
      }}
      options={options}
      pending={pending}
      placeholder={placeholder}
      ref={input}
      tools={
        composerTools.length > 0 && (
          <Menu
            actions={composerTools.map((tool) => ({
              icon: tool.icon,
              id: tool.id,
              label: tool.title,
            }))}
            onAction={(id) => void runTool(id)}
          >
            <IconButton icon="plus" label="Composer Tools" />
          </Menu>
        )
      }
      value={prompt}
    />
  );
}
