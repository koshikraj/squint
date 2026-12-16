/** How a session was opened: the earlier one picked up, or a new one. */
export type Opened = "resumed" | "loaded" | "new";

type Steps<T> = {
  /** `session/resume`, when the agent offers it and there's a session to pick up. */
  resume?: () => Promise<T>;
  /** `session/load`, likewise. */
  load?: () => Promise<T>;
  /** `session/new`. */
  create: () => Promise<T>;
};

/**
 * Opens the session to talk in. An earlier session is picked up with
 * `session/resume`, or else `session/load`; if the agent can't do either, or
 * no longer has the session, a new one starts.
 */
export async function openSession<T>({ resume, load, create }: Steps<T>): Promise<{ how: Opened; session: T }> {
  if (resume) {
    try {
      return { how: "resumed", session: await resume() };
    } catch {
      // The agent may still be able to load it.
    }
  }
  if (load) {
    try {
      return { how: "loaded", session: await load() };
    } catch {
      // It doesn't have the session any more; start afresh.
    }
  }
  return { how: "new", session: await create() };
}
