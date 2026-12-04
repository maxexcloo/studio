import { useState } from "react";

import {
  back,
  BottomBar,
  Button,
  ConfirmDialog,
  actionProps,
  menuAction,
  FormGroup,
  FormRow,
  IconButton,
  IconToggle,
  Menu,
  type MenuAction,
  PromptBar,
  Sheet,
  Stack,
  State,
  Surface,
  Switch,
  toast,
  TopBar,
} from "@/kit";
import { catalogue } from "@/media/catalogue";
import { setDebug, useDebug } from "@/platform/environment";

import KitControls from "./KitControls";
import KitGestures from "./KitGestures";
import KitMedia from "./KitMedia";
import { KitSection } from "./KitSection";

import styles from "./KitPage.module.css";

// The same actions, names and icons as the viewers' More menus.
const MENU: MenuAction[] = [
  menuAction("download"),
  menuAction("share"),
  menuAction("delete", { destructive: true, section: true }),
];

/** Every kit component and gesture, with the performance overlay toggle. */
export default function KitPage() {
  const debug = useDebug();
  const [prompt, setPrompt] = useState("");
  const [sheet, setSheet] = useState<"detents" | "fit" | "wide">();
  const [page, setPage] = useState<string>();
  const [confirm, setConfirm] = useState(false);
  const [liked, setLiked] = useState(false);
  const [lastAction, setLastAction] = useState("None yet");
  const onMenu = (id: string) =>
    setLastAction(MENU.find((action) => action.id === id)?.label ?? id);
  const closeSheet = (open: boolean) => !open && setSheet(undefined);

  return (
    <Surface
      bottom={
        <BottomBar>
          <PromptBar
            label="Prompt"
            onChange={setPrompt}
            onSubmit={() => setPrompt("")}
            options={["Image", "Portrait", "4 Variations"].map((option) => (
              <Button key={option}>{option}</Button>
            ))}
            placeholder="PromptBar: focus to expand"
            tools={<IconButton icon="attach" label="Attach" />}
            value={prompt}
          />
        </BottomBar>
      }
      label="Kit"
      top={
        <TopBar
          actions={
            <Menu actions={MENU} onAction={onMenu}>
              <IconButton icon="more" label="More" />
            </Menu>
          }
          onBack={() => back()}
          title="Kit"
        />
      }
    >
      <Stack gap={8} measure padding={4}>
        <KitSection title="Performance">
          <FormGroup footer="Shows input Hz, frame rate, worker canvas rate and long tasks. Tap it to hide.">
            <Switch isSelected={debug} label="Performance Overlay" onChange={setDebug} />
          </FormGroup>
        </KitSection>

        <KitSection title="Buttons">
          <Stack direction="row" gap={2} wrap>
            <Button variant="primary">Generate</Button>
            <Button>Secondary</Button>
            <Button variant="plain">Plain</Button>
            <Button variant="danger">Delete</Button>
            <Button isPending>Pending</Button>
            <Button isDisabled>Disabled</Button>
          </Stack>
          <Stack direction="row" gap={2}>
            <IconToggle {...actionProps("like")} isSelected={liked} onChange={setLiked} />
            <IconButton {...actionProps("enhance")} tone="glass" />
            <IconButton {...actionProps("send")} tone="primary" />
            <Menu actions={MENU} onAction={onMenu}>
              <Button icon="more">More</Button>
            </Menu>
          </Stack>
          <p className={styles.note}>Last menu action: {lastAction}</p>
        </KitSection>

        <KitSection title="Overlays">
          <Stack direction="row" gap={2} wrap>
            <Button onPress={() => setSheet("detents")}>Half and Full</Button>
            <Button onPress={() => setSheet("fit")}>Fit Content</Button>
            <Button onPress={() => setSheet("wide")}>Wide, Nested</Button>
            <Button onPress={() => setConfirm(true)}>Confirm</Button>
            <Button
              onPress={() =>
                toast({
                  action: {
                    label: "Undo",
                    onAction: () => toast({ kind: "success", title: "Restored" }),
                  },
                  description: "It stays in Recently Deleted for 30 days.",
                  title: "Moved to Trash",
                })
              }
            >
              Toast
            </Button>
          </Stack>
        </KitSection>

        <KitSection title="States">
          <State
            description="Nothing generated yet. Describe something to make."
            kind="empty"
            title="No Media"
            variant="inline"
          />
          <State
            description="Fetching the newest items from the server."
            kind="loading"
            title="Loading Gallery"
            variant="inline"
          />
          <State
            action={<Button>Resume</Button>}
            description="Dream is paused until you resume it."
            kind="paused"
            title="Paused"
            variant="inline"
          />
          <State
            action={<Button icon="retry">Retry</Button>}
            description="The worker stopped responding. Nothing was lost; retry when ready."
            kind="failed"
            title="Generation Failed"
            variant="inline"
          />
          <State
            description="Showing cached media. New work sends when you reconnect."
            kind="offline"
            title="Offline"
            variant="inline"
          />
        </KitSection>

        <KitControls />
        <KitMedia />
        <KitGestures />
      </Stack>

      <Sheet
        detents={[0.5, 1]}
        isOpen={sheet === "detents"}
        onOpenChange={closeSheet}
        title="Detents"
      >
        <Stack gap={4}>
          <p>Rests at half height. Swipe up to expand, down to dismiss, or tap above it.</p>
          <FormGroup>
            {catalogue.slice(0, 12).map((item) => (
              <FormRow detail={`${item.width} × ${item.height}`} key={item.id} label={item.title} />
            ))}
          </FormGroup>
        </Stack>
      </Sheet>
      <Sheet detents="fit" isOpen={sheet === "fit"} onOpenChange={closeSheet} title="Fit Content">
        <p>Sized to its content, with a single resting point.</p>
      </Sheet>
      <Sheet
        actions={page && <Button variant="plain">Save</Button>}
        isOpen={sheet === "wide"}
        onBack={page ? () => setPage(undefined) : undefined}
        onOpenChange={(open) => {
          closeSheet(open);
          setPage(undefined);
        }}
        size="wide"
        title={page ?? "Sections"}
      >
        {page ? (
          <p>The {page} page: Back returns to the list, and actions sit beside Close.</p>
        ) : (
          <FormGroup title="Navigation Inside a Sheet">
            {["Models", "Styles", "Guides"].map((name) => (
              <FormRow key={name} label={name} onPress={() => setPage(name)} />
            ))}
          </FormGroup>
        )}
      </Sheet>
      <ConfirmDialog
        confirmLabel="Empty Trash"
        description="This permanently deletes everything in Trash. You can't undo this."
        destructive
        isOpen={confirm}
        onConfirm={() => toast({ kind: "success", title: "Trash emptied" })}
        onOpenChange={setConfirm}
        title="Empty Trash?"
      />
    </Surface>
  );
}
