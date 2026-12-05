import {
  ActionIcon,
  Button,
  Group,
  SegmentedControl,
  Slider,
  Stack,
  Text,
  Tooltip,
} from "@mantine/core";
import { useHotkeys } from "@mantine/hooks";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { TransformComponent, TransformWrapper } from "react-zoom-pan-pinch";
import { queries } from "studio-web";

import { ClearButton } from "../../../ui/ClearButton";
import { DialogFooter } from "../../../ui/ConfirmDialog";
import { icons } from "../../../ui/icons";
import { LoadingState } from "../../../ui/LoadingState";
import { PhoneModal } from "../../../ui/PhoneModal";
import { usePhone } from "../../../ui/usePhone";
import { MediaZoomControls, useMediaZoom } from "../../gallery/MediaZoom";
import { mediaFile } from "./referenceMedia";
import { type MaskTool, useMaskCanvas } from "./useMaskCanvas";

import classes from "./MaskEditor.module.css";

type Props = {
  /** The picture the mask covers: the draft's first reference. */
  id: number;
  mask?: string;
  close: () => void;
  /** The painted mask, or nothing once it is cleared. */
  save: (mask: string | undefined) => void;
};

/** Paint Mask: where an inpainting model repaints the first reference, painted over it. */
export default function MaskEditor(props: Props) {
  const phone = usePhone();
  const picture = useQuery(queries.item(props.id)).data;
  return (
    <PhoneModal
      opened
      onClose={props.close}
      title="Paint the Area to Edit"
      size="xl"
      classNames={phone ? { body: classes.sheetBody } : undefined}
      removeScrollProps={{ allowPinchZoom: true }}
    >
      {picture ? (
        <Painting {...props} width={picture.width} height={picture.height} />
      ) : (
        <LoadingState label="Loading Picture" />
      )}
    </PhoneModal>
  );
}

function Painting({
  id,
  mask,
  close,
  save,
  width,
  height,
}: Props & { width: number; height: number }) {
  const phone = usePhone();
  const [tool, setTool] = useState<MaskTool>("paint");
  const [brush, setBrush] = useState(50);
  const painting = useMaskCanvas({ width, height, initial: mask, brush, tool });
  const zoom = useMediaZoom<HTMLDivElement>(painting.size);
  useHotkeys([
    ["mod+Z", painting.undo],
    ["mod+shift+Z", painting.redo],
    ["mod+Y", painting.redo],
  ]);
  const tools = (
    <SegmentedControl
      aria-label="Mask Tool"
      value={tool}
      onChange={(value) => setTool(value as MaskTool)}
      fullWidth={phone}
      data={[
        { label: "Paint", value: "paint" },
        { label: "Erase", value: "erase" },
        { label: "Hand", value: "hand" },
      ]}
    />
  );
  const edits = (
    <Group gap={4} wrap="nowrap">
      {(
        [
          ["Undo", icons.undo, !painting.history.undo, painting.undo],
          ["Redo", icons.redo, !painting.history.redo, painting.redo],
          ["Invert", icons.invert, false, painting.invert],
        ] as const
      ).map(([label, Icon, disabled, onClick]) => (
        <Tooltip key={label} label={label}>
          <ActionIcon variant="default" aria-label={label} disabled={disabled} onClick={onClick}>
            <Icon size={18} />
          </ActionIcon>
        </Tooltip>
      ))}
    </Group>
  );
  const brushSize = (
    <Group gap="xs" wrap="nowrap" flex={1} miw={0}>
      <Text size="sm" c="dimmed" id="mask-brush">
        Brush
      </Text>
      <Slider
        flex={1}
        aria-labelledby="mask-brush"
        thumbLabel="Brush Size"
        min={10}
        max={150}
        value={brush}
        onChange={setBrush}
      />
    </Group>
  );
  return (
    <Stack gap="sm" flex={1} mih={0}>
      <Text size="sm" c="dimmed">
        Paint over what the model should change; the rest stays as it is.
      </Text>
      <div ref={zoom.viewport} className={classes.viewport} aria-label="Mask Viewport">
        <TransformWrapper
          ref={zoom.transform}
          minScale={0.0001}
          maxScale={8}
          centerZoomedOut
          limitToBounds
          disablePadding
          panning={{ disabled: tool !== "hand", velocityDisabled: true }}
          doubleClick={{ disabled: true }}
          zoomAnimation={{ disabled: zoom.duration === 0, animationTime: zoom.duration }}
          autoAlignment={{ animationTime: zoom.duration, velocityAlignmentTime: zoom.duration }}
          onWheelStart={zoom.manualZoom}
          onWheel={zoom.revealControls}
          onPinchStart={() => {
            painting.cancelStroke();
            zoom.manualZoom();
          }}
          onPinch={zoom.revealControls}
          onPinchStop={zoom.settle}
          onTransform={zoom.onTransform}
        >
          <TransformComponent
            wrapperStyle={{ width: "100%", height: "100%", overflow: "clip" }}
            contentStyle={painting.size}
          >
            <div
              ref={zoom.picture}
              className={classes.painting}
              style={painting.size}
              data-hand={tool === "hand" || undefined}
            >
              <img src={mediaFile(id)} alt="Picture to Mask" draggable={false} />
              <canvas aria-label="Mask Painting" {...painting.canvas} />
            </div>
          </TransformComponent>
        </TransformWrapper>
        <MediaZoomControls zoom={zoom} />
      </div>
      {phone ? (
        <Stack gap="sm" role="toolbar" aria-label="Mask Tools">
          {tools}
          <Group gap="sm" wrap="nowrap">
            {brushSize}
            {edits}
          </Group>
        </Stack>
      ) : (
        <Group gap="md" wrap="nowrap" role="toolbar" aria-label="Mask Tools">
          {tools}
          {brushSize}
          {edits}
        </Group>
      )}
      <DialogFooter onCancel={close}>
        <ClearButton onClear={painting.clear} />
        <Button
          onClick={() => {
            save(painting.save());
            close();
          }}
        >
          Save
        </Button>
      </DialogFooter>
    </Stack>
  );
}
