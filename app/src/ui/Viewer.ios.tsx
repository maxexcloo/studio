// Photos-style viewer: a paging UIScrollView between items, each a zooming UIScrollView (pinch,
// double tap), the iOS zoom transition in and out (swipe down to dismiss) and a tap that hides the
// bars and turns the background black. The title shows the metadata under it; Info and Done trail;
// a set strip and a bottom toolbar led by the amber Iterate menu. Details open in a sheet.
import { Image } from "expo-image";
import { Stack } from "expo-router";
import { useEffect, useRef, useState } from "react";
import {
  FlatList,
  Pressable,
  StatusBar,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";
import { mediaSource } from "studio-web";

import { colours, primary, type } from "@/theme";

import { symbols } from "./icons";
import { PromptBar } from "./PromptBar";
import { Segmented } from "./Segmented";
import { Sheet } from "./Sheet";
import { ToolbarItems } from "./ToolbarItems";
import type { ViewerItem, ViewerProps } from "./types";
import { ViewerPage } from "./ViewerPage";

const STRIP = 40;

/**
 * The viewer measures its own safe area: under the native bottom toolbar, the bottom inset of a
 * provider inside the screen includes the toolbar, so the prompt bar sits on top of it.
 */
export function Viewer(props: ViewerProps) {
  return (
    <SafeAreaProvider>
      <ViewerBody {...props} />
    </SafeAreaProvider>
  );
}

function ViewerBody({
  actions,
  details,
  detailsOpen,
  index,
  items,
  iterate,
  muted,
  onClose,
  onDetailsOpenChange,
  onIndexChange,
  onMutedChange,
  onPrompt,
  onPromptChange,
  playbackRef,
  prompt,
  status,
  strip: source,
  tools,
}: ViewerProps) {
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [bar, setBar] = useState(0);
  const [first] = useState(index);
  const pager = useRef<FlatList<ViewerItem>>(null);
  const strip = useRef<FlatList<ViewerItem>>(null);
  useEffect(() => {
    if (index < items.length)
      strip.current?.scrollToIndex({ animated: true, index, viewPosition: 0.5 });
  }, [index, items.length]);
  const [chrome, setChrome] = useState(true);
  const item = items[index];
  const go = (to: number) => {
    pager.current?.scrollToIndex({ animated: false, index: to });
    onIndexChange(to);
  };
  return (
    <>
      <Stack.Screen
        options={{
          headerShown: chrome,
          headerTitle: () => (
            <View style={styles.title}>
              <Text numberOfLines={1} style={styles.name}>
                {item?.title}
              </Text>
              <Text numberOfLines={1} style={styles.meta}>
                {item?.subtitle}
              </Text>
            </View>
          ),
        }}
      />
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button
          accessibilityLabel="Info"
          icon="info.circle"
          onPress={() => onDetailsOpenChange(!detailsOpen)}
          selected={detailsOpen}
        />
        <Stack.Toolbar.Button onPress={onClose} variant="done">
          Done
        </Stack.Toolbar.Button>
      </Stack.Toolbar>
      <StatusBar hidden={!chrome} />
      <FlatList
        ref={pager}
        data={items}
        getItemLayout={(_, at) => ({ index: at, length: width, offset: width * at })}
        horizontal
        initialScrollIndex={first}
        keyExtractor={(each) => each.id}
        onMomentumScrollEnd={(event) =>
          onIndexChange(Math.round(event.nativeEvent.contentOffset.x / width))
        }
        pagingEnabled
        renderItem={({ index: at, item: each }) => (
          <ViewerPage
            active={at === index}
            item={each}
            muted={muted}
            onMutedChange={onMutedChange}
            onTap={() => setChrome(!chrome)}
            playbackRef={playbackRef}
            zoomTarget={at === first}
          />
        )}
        showsHorizontalScrollIndicator={false}
        style={{ backgroundColor: chrome ? colours.background : "#000", flex: 1 }}
        windowSize={3}
      />
      {chrome && source && (
        <View
          style={[
            styles.source,
            { bottom: insets.bottom + bar + (items.length > 1 ? STRIP + 8 : 0) },
          ]}
        >
          <Segmented {...source} />
        </View>
      )}
      {chrome && items.length > 1 && (
        <FlatList
          ref={strip}
          contentContainerStyle={{ gap: 2, paddingHorizontal: width / 2 - STRIP / 2 }}
          getItemLayout={(_, at) => ({ index: at, length: STRIP + 2, offset: (STRIP + 2) * at })}
          data={items}
          horizontal
          keyExtractor={(each) => each.id}
          renderItem={({ index: at, item: each }) => (
            <Pressable accessibilityLabel={each.title} onPress={() => go(at)}>
              <Image
                source={mediaSource(each.thumb)}
                style={[styles.thumb, at === index && styles.current]}
              />
            </Pressable>
          )}
          showsHorizontalScrollIndicator={false}
          style={[styles.strip, { bottom: insets.bottom + bar }]}
        />
      )}
      {chrome && (
        <PromptBar
          bottomOffset={insets.bottom}
          onLayout={(event) => setBar(event.nativeEvent.layout.height - insets.bottom)}
          onChange={onPromptChange}
          onSubmit={onPrompt}
          placeholder="Prompt…"
          status={status}
          tools={tools}
          value={prompt}
        />
      )}
      <Stack.Toolbar placement="bottom">
        <Stack.Toolbar.Menu
          hidden={!chrome}
          icon="sparkles"
          style={{ color: primary.label }}
          tintColor={primary.fill}
          title="Iterate"
          variant="prominent"
        >
          <ToolbarItems actions={iterate} />
        </Stack.Toolbar.Menu>
        <Stack.Toolbar.Spacer />
        {actions.map((action) =>
          action.menu ? (
            <Stack.Toolbar.Menu
              key={action.key}
              accessibilityLabel={action.title}
              hidden={!chrome}
              icon={symbols[action.icon ?? "more"]}
            >
              <ToolbarItems actions={action.menu} />
            </Stack.Toolbar.Menu>
          ) : (
            <Stack.Toolbar.Button
              key={action.key}
              accessibilityLabel={action.title}
              hidden={!chrome}
              icon={action.icon && symbols[action.icon]}
              onPress={action.onPress}
              tintColor={action.destructive ? colours.danger : undefined}
            />
          ),
        )}
      </Stack.Toolbar>
      <Sheet onClose={() => onDetailsOpenChange(false)} open={detailsOpen} title="Details">
        {details}
      </Sheet>
    </>
  );
}

const styles = StyleSheet.create({
  current: { marginHorizontal: 4, opacity: 1, width: STRIP * 1.3 },
  meta: { ...type.footnote, color: colours.muted, textAlign: "center" },
  name: { ...type.headline, color: colours.text, textAlign: "center" },
  source: { left: 16, position: "absolute", right: 16 },
  strip: { flexGrow: 0, left: 0, position: "absolute", right: 0 },
  thumb: { height: STRIP, opacity: 0.75, width: STRIP },
  title: { alignItems: "center", maxWidth: 240 },
});
