import { toast } from "../ui/toast";

/** Copies text, resolving to whether it worked and reporting when it didn't; callers show success in place. */
export async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    toast.error("Your browser couldn't copy the text.");
    return false;
  }
  return true;
}
