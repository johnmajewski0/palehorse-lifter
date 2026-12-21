import { completeMeetCloseOut, persistedSnapshotMatches } from "./meetCloseOut";

const state = {
  versions: { stateVersion: "test" },
  language: "en",
  meet: { name: "Test Meet", date: "2026-12-21" },
  registration: { entries: [] },
  lifting: { currentFlight: 1 },
};
const snapshot = JSON.stringify(state);
const persisted = JSON.stringify({
  ...Object.fromEntries(Object.entries(state).map(([key, value]) => [key, JSON.stringify(value)])),
  _persist: '{"rehydrated":true}',
});

function options() {
  return {
    destination: "cloud" as "cloud" | "local",
    snapshot,
    isCurrent: jest.fn(() => true),
    saveCloud: jest.fn(async () => true),
    flushLocal: jest.fn(async () => undefined),
    readLocal: jest.fn(() => persisted),
    downloadLocal: jest.fn(),
  };
}

test("cloud close out requires the final server save and does not download a file", async () => {
  const args = options();
  expect(await completeMeetCloseOut(args)).toEqual({ ok: true });
  expect(args.saveCloud).toHaveBeenCalledTimes(1);
  expect(args.downloadLocal).not.toHaveBeenCalled();
});

test("cloud conflict, offline, or failed save does not close out", async () => {
  const args = options();
  args.saveCloud.mockResolvedValue(false);
  expect((await completeMeetCloseOut(args)).ok).toBe(false);
  expect(args.downloadLocal).not.toHaveBeenCalled();
});

test("local close out flushes and verifies the draft before requesting a backup", async () => {
  const args = options();
  args.destination = "local";
  expect(await completeMeetCloseOut(args)).toEqual({ ok: true });
  expect(args.flushLocal).toHaveBeenCalledTimes(1);
  expect(args.readLocal).toHaveBeenCalledTimes(1);
  expect(args.downloadLocal).toHaveBeenCalledTimes(1);
  expect(args.saveCloud).not.toHaveBeenCalled();
});

test("a missing, malformed or stale browser snapshot cannot pass verification", async () => {
  expect(persistedSnapshotMatches(null, snapshot)).toBe(false);
  expect(persistedSnapshotMatches("{", snapshot)).toBe(false);
  expect(persistedSnapshotMatches(persisted, JSON.stringify({ ...state, lifting: {} }))).toBe(false);
  const args = options();
  args.destination = "local";
  args.readLocal.mockReturnValue("{}");
  expect((await completeMeetCloseOut(args)).ok).toBe(false);
  expect(args.downloadLocal).not.toHaveBeenCalled();
});

test("newer edits or a replacement during the final cloud save prevent navigation", async () => {
  const args = options();
  args.isCurrent.mockReturnValueOnce(true).mockReturnValueOnce(false);
  expect((await completeMeetCloseOut(args)).ok).toBe(false);
});

test("newer edits while flushing browser storage prevent download and navigation", async () => {
  const args = options();
  args.destination = "local";
  args.isCurrent.mockReturnValueOnce(true).mockReturnValueOnce(false);
  expect((await completeMeetCloseOut(args)).ok).toBe(false);
  expect(args.downloadLocal).not.toHaveBeenCalled();
});

test("local storage or download errors prevent navigation", async () => {
  const args = options();
  args.destination = "local";
  args.downloadLocal.mockImplementation(() => {
    throw new Error("Download unavailable");
  });
  expect((await completeMeetCloseOut(args)).ok).toBe(false);
  args.flushLocal.mockRejectedValue(new Error("Storage blocked"));
  expect((await completeMeetCloseOut(args)).ok).toBe(false);
});
