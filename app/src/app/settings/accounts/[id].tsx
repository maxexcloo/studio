import { useLocalSearchParams } from "expo-router";

import { AccountEditor } from "@/components/admin/AccountEditor";

export default function AccountScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <AccountEditor id={id} />;
}
