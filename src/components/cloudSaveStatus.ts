export type CloudSaveState = "local" | "pending" | "saved" | "failed" | "conflict" | "sign-in";

interface StorageStatus {
  online: boolean;
  saving: boolean;
  automatic: boolean;
  cloudState: CloudSaveState;
}

export function storageIndicator({ online, saving, automatic, cloudState }: StorageStatus): {
  label: string;
  color: string;
} {
  // A successful network connection is not proof that the latest meet was saved.
  if (!online) return { label: "Local · offline", color: "#ffce80" };
  if (saving) return { label: automatic ? "Cloud saving…" : "Opening…", color: "#ffce80" };
  if (cloudState === "conflict") return { label: "Cloud conflict", color: "#ffabab" };
  if (cloudState === "sign-in") return { label: "Sign-in required", color: "#ffabab" };
  if (cloudState === "failed") return { label: "Cloud error", color: "#ffabab" };
  if (!automatic) return { label: "Local only", color: "#eee" };
  if (cloudState === "saved") return { label: "Cloud saved", color: "#9be5a8" };
  return { label: "Cloud pending", color: "#ffce80" };
}
