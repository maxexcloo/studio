import { Anchor, Badge, Group, Image, Stack, Text, Tooltip, UnstyledButton } from "@mantine/core";
import { type MouseEvent, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router";
import type { StoreMedia } from "studio-web/types";

import { compareNames } from "../../ui/compareNames";
import { DetailSection } from "../../ui/DetailSection";
import { mediaThumb } from "../generation/composer/referenceMedia";
import { actions } from "./origins";
import { followed, galleryPath, type GalleryState, viewerPath } from "./viewerLink";
import { mediaKind, mediaTitle } from "./ViewerPicture";

import classes from "./MediaDetails.module.css";

export function PartLabel({ children }: { children: ReactNode }) {
  return (
    <Text size="xs" c="dimmed">
      {children}
    </Text>
  );
}

const pathOf = (item: StoreMedia) => viewerPath({ id: String(item.id), type: mediaKind(item) });

/** A followed result opens as a viewer step where the viewer can; otherwise its link leaves. */
const openHere = (item: StoreMedia, open?: (item: StoreMedia) => void) =>
  open &&
  ((event: MouseEvent) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    open(item);
  });

/**
 * A caption folds to five lines when longer, its last line fading out under Expand; expanded,
 * Collapse follows its last word.
 */
function CaptionText({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [expanded, setExpanded] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || expanded) return;
    const measure = () => setLong(element.scrollHeight > element.clientHeight + 1);
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text, expanded]);
  const toggle = (
    <Anchor
      component="button"
      type="button"
      fz="inherit"
      className={classes.fold}
      aria-label={expanded ? "Collapse Caption" : "Expand Caption"}
      aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}
    >
      {expanded ? "Collapse" : "Expand"}
    </Anchor>
  );
  return (
    <div className={classes.caption}>
      <Text
        ref={ref}
        size="sm"
        className={expanded ? classes.captionText : `${classes.captionText} ${classes.folded}`}
        data-long={(long && !expanded) || undefined}
      >
        {text}
        {expanded && <> {toggle}</>}
      </Text>
      {long && !expanded && <span className={classes.unfold}>{toggle}</span>}
    </div>
  );
}

/** The gallery caption and its tags, each searching the gallery for it. */
export function Caption({ item }: { item: StoreMedia }) {
  const tags = [...(item.tags ?? [])].sort(compareNames);
  if (!item.caption && !tags.length) return null;
  return (
    <DetailSection title="Caption">
      {item.caption && <CaptionText text={item.caption} />}
      {!!tags.length && (
        <Group gap={4} aria-label="Caption Tags">
          {tags.map((tag) => (
            <Badge
              key={tag}
              component={Link}
              to={galleryPath(mediaKind(item))}
              state={{ q: tag } satisfies GalleryState}
              aria-label={`Search ${tag}`}
              variant="default"
              radius="sm"
              size="sm"
              fw={400}
              style={{ cursor: "pointer" }}
            >
              {tag}
            </Badge>
          ))}
        </Group>
      )}
    </DetailSection>
  );
}

/** A lineage step's link to a related result: its thumbnail, then its role and title. */
function RelatedLink({
  item,
  label,
  open,
}: {
  item: StoreMedia;
  label: string;
  open?: (item: StoreMedia) => void;
}) {
  return (
    <Anchor
      component={Link}
      to={pathOf(item)}
      state={followed}
      size="sm"
      ta="left"
      maw="100%"
      className={classes.step}
      onClick={openHere(item, open)}
    >
      <Image
        src={mediaThumb(item.id)}
        alt=""
        w={48}
        h={48}
        radius="sm"
        loading="lazy"
        fallbackSrc=""
        className={classes.marker}
      />
      <span>
        <PartLabel>{label}</PartLabel>
        {mediaTitle(item)}
      </span>
    </Anchor>
  );
}

/**
 * Lineage as a flow down a rail: the original, the result it was made from (named by its action),
 * this result, then the versions made from it and the results that took it as a reference. A
 * dotted stretch stands for the steps between.
 */
export function LineageFlow({
  item,
  versions,
  derived,
  changes,
  open,
}: {
  item: StoreMedia;
  versions: StoreMedia[];
  derived: StoreMedia[];
  /** What this result changed from the one it was made from. */
  changes: (source: StoreMedia) => string[];
  open?: (item: StoreMedia) => void;
}) {
  const source = versions.find(({ id }) => id === item.parentId);
  const original =
    versions[0]?.id !== item.id && versions[0]?.id !== source?.id ? versions[0] : undefined;
  const children = versions.filter(({ parentId }) => parentId === item.id);
  const changed = source ? changes(source) : [];
  const madeFrom = (item.action && actions[item.action]?.of) || "Made From";
  return (
    <ol className={classes.flow}>
      {original && (
        <li>
          <RelatedLink item={original} label="Original" open={open} />
        </li>
      )}
      {original && source && source.parentId !== original.id && (
        <li data-gap>
          <Text size="xs" c="dimmed">
            Earlier Steps
          </Text>
        </li>
      )}
      {source ? (
        <li>
          <RelatedLink item={source} label={madeFrom} open={open} />
        </li>
      ) : (
        item.parentId && (
          <li className={classes.step}>
            <span className={classes.marker} />
            <span>
              <PartLabel>{madeFrom}</PartLabel>
              <Text size="sm" c="dimmed">
                Source Result Unavailable
              </Text>
            </span>
          </li>
        )
      )}
      {!!changed.length && (
        <li data-gap>
          <Stack gap={2}>
            <PartLabel>Changes From Source</PartLabel>
            {changed.map((line) => (
              <Text key={line} size="xs" c="dimmed">
                {line}
              </Text>
            ))}
          </Stack>
        </li>
      )}
      <li className={classes.step} data-current>
        <span className={classes.marker} />
        <Text size="sm" fw={500}>
          This Result
        </Text>
      </li>
      {[
        ...children.map((child) => ["Version", child] as const),
        ...derived.map((child) => ["Derived", child] as const),
      ].map(([label, child]) => (
        <li key={child.id} data-branch>
          <RelatedLink item={child} label={label} open={open} />
        </li>
      ))}
    </ol>
  );
}

/** A reference's thumbnail, named by its role, linking to the gallery item it was. */
export function ReferenceLink({ id, role }: { id: number; role: string }) {
  return (
    <Tooltip label={role}>
      <UnstyledButton
        component={Link}
        to={viewerPath({ id: String(id), type: "image" })}
        state={followed}
        aria-label={`Open ${role}`}
      >
        <Image src={mediaThumb(id)} alt="" w={48} h={48} radius="sm" fallbackSrc="" />
      </UnstyledButton>
    </Tooltip>
  );
}
