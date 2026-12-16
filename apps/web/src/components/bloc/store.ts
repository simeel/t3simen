import { useSyncExternalStore } from "react";

/**
 * Per-device Workspace state: panel layout, reply drafts and summaries. Everything that decides
 * what may be written (servers, customer locks, held changes) lives on the server.
 */
export const tabs = ["Inbox", "Ticket", "Customer", "Changes"] as const;
export type Tab = (typeof tabs)[number];

export type Draft = {
  text: string;
  /** Epoch ms of the last edit. */
  at: number;
  /** The ticket revision the writer last reviewed. */
  revision: string;
  ai: boolean;
  /** An AI draft is sent only after the person confirms they checked it. */
  reviewed: boolean;
  /** The agent request this draft came from, so its suggestion is not offered twice. */
  source?: string;
  workNotes?: string;
};

export type Summary = {
  needs: string;
  tried: string;
  open: string;
  next: string;
  requestId: string;
  count: number;
};

type State = {
  open: boolean;
  tab: Tab;
  width: number;
  drafts: Record<string, Draft>;
  summaries: Record<string, Summary>;
  /** The last save failed, so drafts may exist only in memory. */
  storageFull: boolean;
};

const KEY = "t3:bloc:v2";
const MAX_AGE_MS = 30 * 86_400_000;
const fallback: State = {
  open: false,
  tab: "Inbox",
  width: 440,
  drafts: {},
  summaries: {},
  storageFull: false,
};

function restore(): State {
  try {
    const stored = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<State>;
    const cutoff = Date.now() - MAX_AGE_MS;
    const drafts = Object.fromEntries(
      Object.entries(stored.drafts ?? {}).filter(([, draft]) => draft.at > cutoff),
    );
    return {
      ...fallback,
      ...stored,
      tab: tabs.includes(stored.tab as Tab) ? (stored.tab as Tab) : "Inbox",
      drafts,
      storageFull: false,
    };
  } catch {
    return fallback;
  }
}

let state = typeof localStorage === "undefined" ? fallback : restore();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const current = () => state;
export const useBloc = () => useSyncExternalStore(subscribe, current, current);

export function save(patch: Partial<Omit<State, "storageFull">>) {
  state = { ...state, ...patch };
  try {
    const { storageFull: _ignored, ...persisted } = state;
    localStorage.setItem(KEY, JSON.stringify(persisted));
    state = state.storageFull ? { ...state, storageFull: false } : state;
  } catch {
    state = { ...state, storageFull: true };
  }
  for (const listener of listeners) listener();
}

export function show(tab: Tab) {
  save({ open: true, tab });
}

/** A collision-free key from parts such as environment, server and ticket id. */
export const scope = (...parts: ReadonlyArray<string>) => JSON.stringify(parts);

export function saveDraft(key: string, draft: Draft | null) {
  const drafts = { ...state.drafts };
  if (draft) drafts[key] = draft;
  else delete drafts[key];
  save({ drafts });
}

export function saveSummary(key: string, summary: Summary) {
  save({ summaries: { ...state.summaries, [key]: summary } });
}
