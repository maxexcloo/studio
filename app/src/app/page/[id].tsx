// A Library or Settings page pushed from its list on phones and iPhone.
import { useLocalSearchParams } from "expo-router";
import { StyleSheet, View } from "react-native";

import { PageBody } from "@/components/Pages";
import { useLibraryPages, useSettingsPages } from "@/components/pages";
import { colours } from "@/theme";
import { Empty } from "@/ui/Empty";
import { Header } from "@/ui/Header";
import { useInsets } from "@/ui/insets";

export default function PageScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const pages = [...useSettingsPages(), ...useLibraryPages()];
  const page = pages.find((each) => each.id === id);
  const insets = useInsets();
  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      <Header title={page?.title ?? ""} />
      {page ? <PageBody page={page} /> : <Empty title="This page is not available." />}
    </View>
  );
}

const styles = StyleSheet.create({ screen: { backgroundColor: colours.grouped, flex: 1 } });
