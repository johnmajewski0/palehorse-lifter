import { storageIndicator } from "./cloudSaveStatus";

const local = { online: true, saving: false, automatic: false, cloudState: "local" as const };

test("local and paused modes never claim a cloud save", () => {
  expect(storageIndicator(local).label).toBe("Local only");
  expect(storageIndicator({ ...local, cloudState: "saved" }).label).toBe("Local only");
});

test("distinguishes pending and confirmed cloud saves", () => {
  expect(storageIndicator({ ...local, automatic: true, cloudState: "pending" }).label).toBe("Cloud pending");
  expect(storageIndicator({ ...local, automatic: true, cloudState: "saved" }).label).toBe("Cloud saved");
  expect(storageIndicator({ ...local, automatic: true, cloudState: "saved", saving: true }).label).toBe(
    "Cloud saving…",
  );
});

test("offline, errors, conflicts and expired sessions stay visible when minimized", () => {
  expect(storageIndicator({ ...local, online: false, automatic: true, cloudState: "saved" }).label).toBe(
    "Local · offline",
  );
  expect(storageIndicator({ ...local, automatic: true, cloudState: "failed" }).label).toBe("Cloud error");
  expect(storageIndicator({ ...local, cloudState: "conflict" }).label).toBe("Cloud conflict");
  expect(storageIndicator({ ...local, cloudState: "sign-in" }).label).toBe("Sign-in required");
});

test("opening a saved competition is not displayed as a successful save", () => {
  expect(storageIndicator({ ...local, saving: true }).label).toBe("Opening…");
});
