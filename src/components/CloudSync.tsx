// Pale Horse competition storage. The authenticated reverse proxy supplies
// the API key. Redux Persist remains the independent local working copy.
import React, { useEffect, useRef, useState } from "react";
import { useStore } from "react-redux";
import { saveAs } from "file-saver";
import Modal from "react-bootstrap/Modal";
import { CloudSaveState, storageIndicator } from "./cloudSaveStatus";
import { overwriteStore } from "../actions/globalActions";
import { GlobalState } from "../types/stateTypes";
import { stateVersion } from "../versions";

interface ActiveMeet {
  id: string;
  revision: number;
  signature: string;
}
interface SavedMeet {
  id: string;
  name: string;
  current_revision: number;
  updated_at: string;
}
const ACTIVE_KEY = "palehorse-cloud-meet";
const REPLACED = "palehorse-meet-replaced";
const snapshotOf = (raw: GlobalState): GlobalState => ({
  versions: raw.versions,
  language: raw.language,
  meet: raw.meet,
  registration: raw.registration,
  lifting: raw.lifting,
});
const signatureOf = (state: GlobalState): string => JSON.stringify([state.meet.name, state.meet.date]);
const readActive = (): ActiveMeet | null => {
  try {
    const raw = localStorage.getItem(ACTIVE_KEY);
    const record = raw ? JSON.parse(raw) : null;
    return record && typeof record.id === "string" && Number.isInteger(record.revision) &&
      record.revision >= 0 && typeof record.signature === "string" ? record : null;
  } catch (error) {
    return null;
  }
};

const CloudSync = () => {
  const store = useStore<GlobalState>();
  const [showPanel, setShowPanel] = useState(false);
  const [cloudState, setCloudState] = useState<CloudSaveState>("local");
  const active = useRef<ActiveMeet | null>(readActive());
  const generation = useRef(0);
  const busy = useRef(false);
  const enabled = useRef(false);
  const lastSent = useRef("");
  const [saving, setSaving] = useState(false);
  const [automatic, setAutomatic] = useState(false);
  const [status, setStatus] = useState("Browser saves active. Choose a server save or open a competition.");
  const [saved, setSaved] = useState<SavedMeet[]>([]);
  const [selected, setSelected] = useState("");
  const [listStatus, setListStatus] = useState("");
  const [lastSaved, setLastSaved] = useState("");
  const [online, setOnline] = useState(navigator.onLine);

  const changeActive = (record: ActiveMeet | null) => {
    active.current = record;
    try {
      if (record) localStorage.setItem(ACTIVE_KEY, JSON.stringify(record));
      else localStorage.removeItem(ACTIVE_KEY);
    } catch (error) {
      // The server save remains valid even if browser storage is unavailable.
    }
  };
  const setAuto = (value: boolean) => {
    enabled.current = value;
    setAutomatic(value);
  };
  const reset = () => {
    generation.current += 1;
    setAuto(false);
    changeActive(null);
    lastSent.current = "";
    setLastSaved("");
    setCloudState("local");
    setStatus("Competition changed. Save as new or open a saved competition.");
  };
  const refresh = async () => {
    try {
      const response = await fetch("/api/meets", { cache: "no-store", credentials: "same-origin" });
      if (!response.ok) throw new Error("HTTP " + response.status);
      const rows: SavedMeet[] = await response.json();
      if (!Array.isArray(rows)) throw new Error("Invalid competition list");
      setSaved(rows);
      setListStatus(rows.length ? "" : "No server competitions yet.");
    } catch (error) {
      setListStatus("Cannot refresh saved competitions. Check your connection and sign-in.");
    }
  };
  const save = async () => {
    if (busy.current) return;
    const record = active.current;
    const snapshot = snapshotOf(store.getState());
    if (!snapshot.meet.name.trim()) {
      setCloudState("pending");
      setStatus("Give your competition a name before saving.");
      return;
    }
    if (!record || record.signature !== signatureOf(snapshot)) {
      setAuto(false);
      setCloudState("local");
      setStatus("This competition is not linked to a server record. Save as new to continue.");
      return;
    }
    const body = JSON.stringify(snapshot);
    if (body === lastSent.current) {
      setCloudState("saved");
      setStatus("All changes saved to server.");
      return;
    }
    const token = generation.current;
    busy.current = true;
    setSaving(true);
    setStatus("Saving to server...");
    try {
      const response = await fetch("/api/meets/" + record.id, {
        method: "PUT",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expected_revision: record.revision, snapshot }),
      });
      if (token !== generation.current) return;
      if (response.status === 409) {
        setAuto(false);
        setCloudState("conflict");
        setStatus("Conflict: a newer server copy exists. Save to File before opening it, or save as new.");
        return;
      }
      if (response.status === 401 || response.status === 403) {
        setAuto(false);
        setCloudState("sign-in");
        setStatus("Sign-in required. Local changes retained; sign in again and choose Save now.");
        return;
      }
      if (!response.ok) throw new Error("HTTP " + response.status);
      const result = await response.json();
      if (token !== generation.current) return;
      if (result.id !== record.id || result.revision !== record.revision + 1) throw new Error("Unexpected revision");
      changeActive({ ...record, revision: result.revision });
      lastSent.current = body;
      setLastSaved(new Date().toLocaleTimeString());
      const current = JSON.stringify(snapshotOf(store.getState())) === body;
      setCloudState(current ? "saved" : "pending");
      setStatus(current ? "All changes saved to server." : "Server saved; newer local changes pending.");
      void refresh();
    } catch (error) {
      if (token === generation.current) {
        setCloudState("failed");
        setStatus("Server unavailable or save failed. Local changes retained; retry when connected.");
      }
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };
  const saveNow = () => {
    if (busy.current) return;
    if (!active.current || active.current.signature !== signatureOf(store.getState())) {
      setStatus("Choose Save as new competition first.");
      return;
    }
    setAuto(true);
    void save();
  };
  const saveNew = () => {
    if (busy.current) return;
    const state = snapshotOf(store.getState());
    if (!state.meet.name.trim()) {
      setStatus("Give your competition a name in Meet Setup first.");
      return;
    }
    if (!window.confirm("Save the current competition as a new server record? Existing server records will be kept.")) return;
    reset();
    changeActive({ id: window.crypto.randomUUID(), revision: 0, signature: signatureOf(state) });
    setAuto(true);
    void save();
  };
  const openSaved = async () => {
    if (!selected || busy.current) return;
    const before = snapshotOf(store.getState());
    const beforeBody = JSON.stringify(before);
    if (before.meet.name.trim() && !window.confirm("Open the selected server competition? A recovery file of your current meet will be downloaded first.")) return;
    setAuto(false);
    const token = generation.current;
    busy.current = true;
    setSaving(true);
    try {
      const response = await fetch("/api/meets/" + selected, { cache: "no-store", credentials: "same-origin" });
      if (!response.ok) throw new Error("HTTP " + response.status);
      const server = await response.json();
      const candidate = server.snapshot;
      // Reject incompatible or incomplete snapshots (including API smoke fixtures).
      const sections: (keyof GlobalState)[] = ["versions", "meet", "registration", "lifting"];
      const complete = candidate && sections.every((key) => candidate[key] &&
        Object.keys(before[key]).every((field) => Object.prototype.hasOwnProperty.call(candidate[key], field)));
      if (!complete || candidate.versions.stateVersion !== stateVersion || typeof candidate.language !== "string" ||
        typeof candidate.meet.name !== "string" || !Array.isArray(candidate.registration.entries) ||
        !Array.isArray(candidate.meet.divisions) || !Array.isArray(candidate.meet.plates) ||
        server.id !== selected || !Number.isInteger(server.current_revision) || server.current_revision < 1) {
        throw new Error("Incompatible or incomplete competition snapshot");
      }
      if (generation.current !== token || JSON.stringify(snapshotOf(store.getState())) !== beforeBody) {
        throw new Error("Local competition changed while loading; try again");
      }
      if (before.meet.name.trim()) {
        saveAs(new Blob([beforeBody], { type: "application/json;charset=utf-8" }), "palehorse-recovery-" + new Date().toISOString().replace(/[:.]/g, "-") + ".openlifter");
      }
      store.dispatch(overwriteStore(candidate));
      changeActive({ id: server.id, revision: server.current_revision, signature: signatureOf(candidate) });
      lastSent.current = JSON.stringify(snapshotOf(store.getState()));
      setLastSaved(new Date().toLocaleTimeString());
      setAuto(true);
      setCloudState("saved");
      setStatus("Competition opened. Automatic saving enabled.");
    } catch (error) {
      setCloudState("failed");
      setStatus("Could not open competition: " + (error instanceof Error ? error.message : "unknown error") + ". Local work retained.");
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };

  // Observe explicit meet replacement, even if the new file has the same name/date.
  useEffect(() => {
    const replaced = () => reset();
    try { sessionStorage.removeItem("palehorse-api-key"); } catch (error) { /* optional storage */ }
    window.addEventListener(REPLACED, replaced);
    return () => window.removeEventListener(REPLACED, replaced);
  }, []);
  useEffect(() => {
    const timer = window.setInterval(() => { if (enabled.current) void save(); }, 5000);
    const connected = () => { setOnline(true); if (enabled.current) void save(); };
    const disconnected = () => { setOnline(false); };
    const unsubscribe = store.subscribe(() => {
      if (enabled.current && !busy.current && JSON.stringify(snapshotOf(store.getState())) !== lastSent.current) {
        setCloudState((current) => (current === "failed" ? current : "pending"));
        setStatus((current) => current.startsWith("Server unavailable") ? current : "Local changes pending server save.");
      }
    });
    window.addEventListener("online", connected);
    window.addEventListener("offline", disconnected);
    return () => { window.clearInterval(timer); unsubscribe(); window.removeEventListener("online", connected); window.removeEventListener("offline", disconnected); };
  }, [store]);
  useEffect(() => {
    const show = () => {
      setShowPanel(true);
      void refresh();
    };
    window.addEventListener("palehorse-open-competition-storage", show);
    return () => window.removeEventListener("palehorse-open-competition-storage", show);
  }, []);

  const buttonStyle = { marginTop: 6, width: "100%", padding: 5 };
  const indicator = storageIndicator({ online, saving, automatic, cloudState });
  return (
    <>
      <button
        type="button"
        className="btn btn-sm btn-outline-light ml-auto mr-2 order-lg-last"
        style={{ color: indicator.color, borderColor: indicator.color, backgroundColor: "#202020", whiteSpace: "nowrap", fontWeight: 600, fontSize: 12, minWidth: 132 }}
        aria-haspopup="dialog"
        aria-expanded={showPanel}
        title="Competition storage — click to manage local and cloud saves"
        onClick={() => {
          setShowPanel(true);
          void refresh();
        }}
      >
        <span className="sr-only">Competition storage: </span>
        <span aria-live="polite">{indicator.label}</span>{" "}
        <span aria-hidden="true">▾</span>
      </button>
      <Modal
        show={showPanel}
        onHide={() => setShowPanel(false)}
        aria-labelledby="competition-storage-title"
        scrollable
        onEntered={() => document.getElementById("saved-competition")?.focus()}
      >
        <Modal.Header closeButton>
          <Modal.Title id="competition-storage-title">Competition storage</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <p role="status" aria-live="polite" style={{ fontSize: 13, marginBottom: 6 }}>{status}</p>
          {!online && <p style={{ fontSize: 12, color: "#795100" }}>Offline - keep working locally.</p>}
          <p style={{ fontSize: 12 }}>
            <a href="/api/auth/login">
              Sign in again
            </a>
          </p>
          {lastSaved && <div style={{ fontSize: 12 }}>Last server save/open: {lastSaved}</div>}
          <button type="button" disabled={saving} onClick={saveNow} style={buttonStyle}>Save now / enable auto-save</button>
          {automatic && <button type="button" disabled={saving} onClick={() => { setAuto(false); setCloudState("local"); setStatus("Automatic saving paused. Browser saves remain active."); }} style={buttonStyle}>Pause automatic saving</button>}
          <button type="button" disabled={saving} onClick={saveNew} style={buttonStyle}>Save as new competition</button>
          <hr style={{ borderColor: "#ccc" }} />
          <label htmlFor="saved-competition">Saved competitions</label>
          <select id="saved-competition" value={selected} disabled={saving} onChange={(event) => setSelected(event.target.value)} style={{ width: "100%", color: "#111", background: "#fff" }}>
            <option value="">Select a competition...</option>
            {saved.map((meet) => <option key={meet.id} value={meet.id}>{meet.name} - {new Date(meet.updated_at).toLocaleDateString()} (rev {meet.current_revision})</option>)}
          </select>
          {listStatus && <p style={{ fontSize: 12 }}>{listStatus}</p>}
          <button type="button" disabled={saving || !selected} onClick={() => void openSaved()} style={buttonStyle}>Open competition</button>
          <button type="button" disabled={saving} onClick={() => void refresh()} style={buttonStyle}>Refresh saved competitions</button>
          <p style={{ fontSize: 11, marginTop: 10, marginBottom: 0 }}>Browser saves remain active offline. Use Save to File for extra protection. Never overwrite a conflict blindly.</p>
        </Modal.Body>
        <Modal.Footer>
          <button type="button" className="btn btn-secondary" onClick={() => setShowPanel(false)}>
            Minimize
          </button>
        </Modal.Footer>
      </Modal>
    </>
  );
};

export default CloudSync;
