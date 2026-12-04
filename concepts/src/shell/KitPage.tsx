import { useState } from "react";

import {
  back,
  BottomBar,
  Button,
  Field,
  FormGroup,
  FormRow,
  Grid,
  IconButton,
  Menu,
  type MenuAction,
  PromptBar,
  Sheet,
  Stack,
  Stage,
  State,
  Surface,
  Switch,
  Table,
  type TableColumn,
  TopBar,
  Viewer,
} from "@/kit";
import { catalogue, type MediaItem } from "@/media/catalogue";
import { setDebug, useDebug } from "@/platform/environment";

import KitGestures from "./KitGestures";
import { KitSection } from "./KitSection";

import styles from "./KitPage.module.css";

const MENU: MenuAction[] = [
  { icon: "download", id: "download", label: "Download" },
  { icon: "compare", id: "compare", label: "Compare" },
  { destructive: true, id: "delete", label: "Delete", section: true },
];

const COLUMNS: TableColumn<MediaItem>[] = [
  { id: "title", isRowHeader: true, label: "Title" },
  { id: "kind", label: "Kind" },
  { align: "end", id: "width", label: "Width" },
  { align: "end", id: "height", label: "Height" },
];

/** Every kit component and gesture, with the performance overlay toggle. */
export default function KitPage() {
  const debug = useDebug();
  const [prompt, setPrompt] = useState("");
  const [sheet, setSheet] = useState<"detents" | "fit">();
  const [stage, setStage] = useState(0);
  const [viewer, setViewer] = useState<number>();
  const [lastAction, setLastAction] = useState("None yet");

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
            <Menu actions={MENU} onAction={setLastAction}>
              <IconButton icon="more" label="More" />
            </Menu>
          }
          leading={<IconButton icon="back" label="Back" onPress={() => back()} />}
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
            <IconButton icon="heart" label="Keep" />
            <IconButton icon="sparkle" label="Glass" tone="glass" />
            <IconButton icon="send" label="Send" tone="primary" />
            <Menu actions={MENU} onAction={setLastAction}>
              <Button icon="more">Menu</Button>
            </Menu>
          </Stack>
          <p className={styles.note}>Last menu action: {lastAction}</p>
        </KitSection>

        <KitSection title="Sheets">
          <Stack direction="row" gap={2} wrap>
            <Button onPress={() => setSheet("detents")}>Half and Full</Button>
            <Button onPress={() => setSheet("fit")}>Fit Content</Button>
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
            action={<Button>Retry</Button>}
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

        <KitSection title="Fields">
          <Field description="Used in shared links." label="Display Name" placeholder="Your name" />
          <Field
            errorMessage="A seed is a whole number."
            isInvalid
            label="Seed"
            placeholder="Random"
          />
          <FormGroup footer="Rows: navigation, value and switch." title="Form Rows">
            <FormRow detail="Aurora XL" label="Model" onPress={() => undefined} />
            <FormRow label="Aspect Ratio">3:2</FormRow>
            <Switch label="Keep Seed" />
          </FormGroup>
        </KitSection>

        <KitSection title="Table">
          <Table columns={COLUMNS} label="Sample Media" rows={catalogue.slice(0, 6)} />
        </KitSection>

        <KitSection title="Stage">
          <div className={styles.stage}>
            <Stage index={stage} items={catalogue} label="Sample Media" onIndexChange={setStage} />
          </div>
          <p className={styles.note}>
            {stage + 1} of {catalogue.length}. Neighbours are decoded before they arrive.
          </p>
        </KitSection>

        <KitGestures />

        <KitSection title="Grid">
          <Grid items={catalogue} label="Sample Gallery" onAction={setViewer} />
        </KitSection>
      </Stack>

      <Sheet
        detents={[0.5, 1]}
        isOpen={sheet === "detents"}
        onOpenChange={() => setSheet(undefined)}
        title="Detents"
      >
        <Stack gap={4}>
          <p>Rests at half height. Swipe up to expand, down to dismiss, or tap above it.</p>
          {catalogue.slice(0, 12).map((item) => (
            <FormRow detail={`${item.width} × ${item.height}`} key={item.id} label={item.title} />
          ))}
        </Stack>
      </Sheet>
      <Sheet
        detents="fit"
        isOpen={sheet === "fit"}
        onOpenChange={() => setSheet(undefined)}
        title="Fit Content"
      >
        <p>Sized to its content, with a single resting point.</p>
      </Sheet>
      <Viewer
        index={viewer ?? 0}
        isOpen={viewer !== undefined}
        items={catalogue}
        onIndexChange={setViewer}
        onOpenChange={(open) => !open && setViewer(undefined)}
      />
    </Surface>
  );
}
