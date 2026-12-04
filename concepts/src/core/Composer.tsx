import { type ReactNode, useEffect, useRef } from "react";

import { actionProps, IconButton, Menu, PromptBar } from "@/kit";

import { useRegistry } from "./registry";
import { useComposerSlots, useDraft, useHost } from "./Spaces";

type ComposerProps = {
  label: string;
  onSubmit: (prompt: string) => void;
  options?: ReactNode;
  pending?: boolean;
  placeholder: string;
};

/** The composer: its space's own draft, with every plugin's composer tools. */
export function Composer({ label, onSubmit, options, pending, placeholder }: ComposerProps) {
  const { composerTools } = useRegistry();
  const [prompt, setPrompt] = useDraft();
  // Tools see this space's draft, even when another space is current.
  const host = { ...useHost(), prompt, setPrompt };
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
            placement="top start"
            actions={composerTools.map((tool) => ({
              icon: tool.icon,
              id: tool.id,
              label: tool.title,
            }))}
            onAction={(id) => void runTool(id)}
          >
            <IconButton {...actionProps("add")} />
          </Menu>
        )
      }
      value={prompt}
    />
  );
}
