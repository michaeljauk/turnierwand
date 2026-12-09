import { describe, expect, it } from "vitest";
import { createSender } from "../public/js/command-sender.js";

/** The organiser page's one way to send a command and what it does with the answer. */

interface Snap {
  version: number;
  marker: string;
}

function senderFor(
  replies: { status: number; body: { version: number; code?: string } | null }[],
  held: Snap = { version: 5, marker: "mine" },
) {
  const state = { snap: held };
  const posted: Record<string, unknown>[] = [];
  const effects: string[] = [];
  const send = createSender<Snap>({
    post: async (command) => {
      posted.push(command as Record<string, unknown>);
      return replies.shift() ?? { status: 500, body: null };
    },
    getSnap: () => state.snap,
    setSnap: (next) => {
      state.snap = next;
    },
    reload: async () => {
      effects.push("reload");
    },
    showReloaded: () => effects.push("drawn"),
    showSaved: () => effects.push("saved"),
    showConflict: () => effects.push("conflict"),
    showProblem: (body) => effects.push(`problem:${body?.code}`),
  });
  return { send, state, posted, effects };
}

describe("send a command", () => {
  it.each([200, 409, 400, 0])("tells the caller the status %i of the answer", async (status) => {
    const page = senderFor([{ status, body: { version: 6, code: "undoStale" } }]);
    const heard: number[] = [];
    await page.send({ type: "undo" }, { onStatus: (s) => heard.push(s) });
    expect(heard).toEqual([status]);
  });

  it("sends the version the page holds", async () => {
    const page = senderFor([{ status: 200, body: { version: 6 } }]);
    await page.send({ type: "setTeams" });
    expect(page.posted).toEqual([{ type: "setTeams", expectedVersion: 5 }]);
  });

  it("sends the version of an undo instead of the version the page holds", async () => {
    const page = senderFor([{ status: 200, body: { version: 8 } }], { version: 12, marker: "x" });
    await page.send({ type: "renameTeam" }, { expectedVersion: 7 });
    expect(page.posted).toEqual([{ type: "renameTeam", expectedVersion: 7 }]);
  });

  it("loads the state again after an answer, and says saved", async () => {
    const page = senderFor([{ status: 200, body: { version: 6 } }]);
    await page.send({ type: "setTeams" });
    expect(page.effects).toEqual(["reload", "saved"]);
  });

  it("keeps the view and takes the version when the page already shows the change", async () => {
    const page = senderFor([{ status: 200, body: { version: 6 } }]);
    await page.send({ type: "renameTeam" }, { reload: false, quiet: true });
    expect(page.effects).toEqual([]);
    expect(page.state.snap).toEqual({ version: 6, marker: "mine" });
  });

  it("loads the state when someone else wrote before the change", async () => {
    const page = senderFor([{ status: 200, body: { version: 8 } }]);
    await page.send({ type: "renameTeam" }, { reload: false, quiet: true });
    expect(page.effects).toEqual(["reload", "drawn"]);
  });

  it("loads the state and shows the conflict when the room refuses the version", async () => {
    const page = senderFor([{ status: 409, body: { version: 9, code: "versionConflict" } }]);
    expect(await page.send({ type: "renameTeam" })).toBeNull();
    expect(page.effects).toEqual(["reload", "conflict"]);
  });

  it("takes the state and shows the conflict when the room refuses an undo as stale", async () => {
    const page = senderFor([{ status: 409, body: { version: 9, code: "undoStale" } }]);
    expect(await page.send({ type: "undo", entryVersion: 5 })).toBeNull();
    expect(page.effects).toEqual(["reload", "conflict"]);
  });

  it("shows any other refusal of an undo as a problem, without a conflict", async () => {
    const page = senderFor([{ status: 409, body: { version: 9, code: "nothingToUndo" } }]);
    expect(await page.send({ type: "undo", entryVersion: 5 })).toBeNull();
    expect(page.effects).toEqual(["problem:nothingToUndo"]);
  });

  it("sends a row command with the version it builds on", async () => {
    const page = senderFor([{ status: 409, body: { version: 12, code: "versionConflict" } }], {
      version: 12,
      marker: "newer",
    });
    await page.send({ type: "setScore" }, { expectedVersion: 10 });
    expect(page.posted).toEqual([{ type: "setScore", expectedVersion: 10 }]);
    expect(page.effects).toEqual(["reload", "conflict"]);
  });

  it("shows any other refusal as a problem without loading the state", async () => {
    const page = senderFor([{ status: 422, body: { version: 5, code: "duplicateTeamName" } }]);
    expect(await page.send({ type: "renameTeam" })).toBeNull();
    expect(page.effects).toEqual(["problem:duplicateTeamName"]);
  });
});

describe("an answer that carries the admin snapshot", () => {
  /** A page whose `settle` takes the snapshot of an answer and reads the state only without one. */
  function settlingPage(replies: { status: number; body: Record<string, unknown> | null }[]) {
    const state = { snap: { version: 5, marker: "mine" } };
    const effects: string[] = [];
    const send = createSender<Snap>({
      post: async () => (replies.shift() ?? { status: 500, body: null }) as never,
      getSnap: () => state.snap,
      setSnap: (next) => {
        state.snap = next;
      },
      reload: async () => {
        effects.push("reload");
      },
      settle: async (body) => {
        const next = (body as { adminSnapshot?: Snap } | null)?.adminSnapshot;
        if (!next) {
          effects.push("reload");
          return;
        }
        state.snap = next;
      },
      showReloaded: () => effects.push("drawn"),
      showSaved: () => effects.push("saved"),
      showConflict: () => effects.push("conflict"),
      showProblem: () => effects.push("problem"),
    });
    return { send, state, effects };
  }

  it("takes the snapshot of the answer and reads no state", async () => {
    const page = settlingPage([
      { status: 200, body: { version: 6, adminSnapshot: { version: 6, marker: "answer" } } },
    ]);
    await page.send({ type: "setTeams" });
    expect(page.state.snap).toEqual({ version: 6, marker: "answer" });
    expect(page.effects).toEqual(["saved"]);
  });

  it("reads the state when the answer has no snapshot", async () => {
    const page = settlingPage([{ status: 200, body: { version: 6 } }]);
    await page.send({ type: "setTeams" });
    expect(page.effects).toEqual(["reload", "saved"]);
  });

  it("takes the snapshot of a version conflict before it says so", async () => {
    const page = settlingPage([
      {
        status: 409,
        body: { version: 9, code: "versionConflict", adminSnapshot: { version: 9, marker: "now" } },
      },
    ]);
    expect(await page.send({ type: "setTeams" })).toBeNull();
    expect(page.state.snap.marker).toBe("now");
    expect(page.effects).toEqual(["conflict"]);
  });

  it("takes the snapshot of an answer that skipped a version of a kept view, and reads no state", async () => {
    const page = settlingPage([
      { status: 200, body: { version: 8, adminSnapshot: { version: 8, marker: "answer" } } },
    ]);
    await page.send({ type: "renameTeam" }, { reload: false, quiet: true });
    expect(page.state.snap).toEqual({ version: 8, marker: "answer" });
    expect(page.effects).toEqual(["drawn"]);
  });

  it("still reloads the state after the answer skipped a version of a kept view", async () => {
    const page = settlingPage([{ status: 200, body: { version: 8 } }]);
    await page.send({ type: "renameTeam" }, { reload: false, quiet: true });
    expect(page.effects).toEqual(["reload", "drawn"]);
  });
});
