// Library and Settings, each a pushed page with a back control and title. On desktop, legacy's left
// column of grouped pages sits beside the open page; on phones and iPhone, a list pushes each page.
import { router } from "expo-router";
import { Suspense, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { lastPage, rememberPage } from "@/data/lastPage";
import { colours, type } from "@/theme";
import { FormView } from "@/ui/Form";
import { FormColumn } from "@/ui/FormColumn";
import { Header } from "@/ui/Header";
import { Icon } from "@/ui/Icon";
import { Loading } from "@/ui/Loading";
import { Screen } from "@/ui/Screen";
import type { FormSection } from "@/ui/types";
import { useWide } from "@/ui/useWide";

import type { Page } from "./pages";

const groupsOf = (pages: Page[]) => [...new Set(pages.map((page) => page.group))];

/** The pages as navigation rows, grouped; opening one remembers it for next time. */
export const pageList = (pages: Page[], title: string): FormSection[] =>
  groupsOf(pages).map((group) => ({
    fields: pages
      .filter((page) => page.group === group)
      .map((page) => ({
        icon: page.icon,
        id: page.id,
        kind: "link" as const,
        label: page.title,
        onPress: () => {
          rememberPage(title, page.id);
          router.push({ params: { id: page.id }, pathname: "/page/[id]" });
        },
      })),
    id: group,
    title: group,
  }));

/** A page's rows, or its own body. */
export const PageBody = ({ page }: { page: Page }) =>
  "body" in page ? (
    <Suspense fallback={<Loading />}>{page.body}</Suspense>
  ) : (
    <FormView sections={page.sections} />
  );

export function Pages({ pages, title }: { pages: Page[]; title: string }) {
  const wide = useWide();
  const [open, setOpen] = useState(() => lastPage(title) ?? pages[0]?.id);
  const choose = (id: string) => {
    rememberPage(title, id);
    setOpen(id);
  };
  if (!wide)
    return (
      <Screen below grouped>
        <Header large title={title} />
        <FormView sections={pageList(pages, title)} />
      </Screen>
    );
  const page = pages.find((each) => each.id === open) ?? pages[0]!;
  return (
    <Screen>
      <Header title={title} />
      <View style={styles.columns}>
        <ScrollView contentContainerStyle={styles.nav} style={styles.navColumn}>
          {groupsOf(pages).map((group) => (
            <View key={group} style={styles.group}>
              <Text style={styles.groupLabel}>{group}</Text>
              {pages
                .filter((each) => each.group === group)
                .map((each) => {
                  const active = each.id === page.id;
                  return (
                    <Pressable
                      key={each.id}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      onPress={() => choose(each.id)}
                      style={[styles.row, active && styles.active]}
                    >
                      <Icon
                        color={active ? colours.accentText : colours.text}
                        name={each.icon}
                        size={16}
                      />
                      <Text style={[styles.rowLabel, active && { color: colours.accentText }]}>
                        {each.title}
                      </Text>
                    </Pressable>
                  );
                })}
            </View>
          ))}
        </ScrollView>
        <View style={styles.content}>
          <Text style={styles.heading}>{page.title}</Text>
          <FormColumn value>
            <PageBody page={page} />
          </FormColumn>
        </View>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  active: { backgroundColor: colours.accentFill },
  columns: {
    alignSelf: "center",
    flex: 1,
    flexDirection: "row",
    gap: 24,
    maxWidth: 1300,
    minHeight: 0,
    width: "100%",
  },
  // The page title and its rows share one left edge.
  content: { flex: 1, minWidth: 0, paddingHorizontal: 20, paddingTop: 20 },

  group: { gap: 2 },
  groupLabel: {
    ...type.footnote,
    color: colours.muted,
    fontWeight: "600",
    paddingBottom: 4,
    paddingHorizontal: 12,
    paddingTop: 12,
  },
  heading: { ...type.title, color: colours.text, paddingBottom: 8 },
  nav: { gap: 4, padding: 20 },
  navColumn: { flexGrow: 0, width: 320 },
  row: {
    alignItems: "center",
    borderRadius: 12,
    flexDirection: "row",
    gap: 12,
    height: 44,
    paddingHorizontal: 12,
  },
  rowLabel: { ...type.subheadline, color: colours.text },
});
