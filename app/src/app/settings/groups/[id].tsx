import { useLocalSearchParams } from "expo-router";

import { GroupEditor } from "@/components/admin/GroupEditor";

export default function GroupScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <GroupEditor id={id} />;
}
