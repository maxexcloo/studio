// A Library or Settings page pushed from its list on phones and iPhone.
import { useLocalSearchParams } from "expo-router";

import { PageBody } from "@/components/Pages";
import { useLibraryPages, useSettingsPages } from "@/components/pages";
import { Empty } from "@/ui/Empty";
import { Header } from "@/ui/Header";
import { Screen } from "@/ui/Screen";

export default function PageScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const pages = [...useSettingsPages(), ...useLibraryPages()];
  const page = pages.find((each) => each.id === id);
  return (
    <Screen below grouped>
      <Header title={page?.title ?? ""} />
      {page ? <PageBody page={page} /> : <Empty title="This page is not available." />}
    </Screen>
  );
}
