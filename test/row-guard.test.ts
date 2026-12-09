import { describe, expect, it } from "vitest";
import {
  chainAfter,
  createRowGuard,
  definiteAnswer,
  planSend,
  rowCue,
  startChain,
  undoNamedAfter,
  versionChecked,
} from "../public/js/detail/row-guard.js";
import { resultCommandSchema } from "../src/room/commands";

/** A room the guard sends to: each call waits until the test answers it. */
function slowRoom() {
  const sent: string[] = [];
  const answers: ((taken: boolean) => void)[] = [];
  const perform = (commands: string) => {
    sent.push(commands);
    const answer = Promise.withResolvers<boolean>();
    answers.push(answer.resolve);
    return answer.promise;
  };
  /** Answers the oldest open call and lets the guard go on. */
  const answer = async (taken: boolean) => {
    answers.shift()?.(taken);
    for (let tick = 0; tick < 5; tick += 1) await Promise.resolve();
  };
  return { sent, perform, answer };
}

describe("createRowGuard", () => {
  it("ignores a second click with the same commands while the first waits for its answer", async () => {
    const guard = createRowGuard<string>();
    const room = slowRoom();
    const first = guard.run("m1", "score 2:1", room.perform);
    expect(await guard.run("m1", "score 2:1", room.perform)).toBe("ignored");
    expect(guard.busy("m1")).toBe(true);
    await room.answer(true);
    expect(await first).toBe("sent");
    expect(guard.busy("m1")).toBe(false);
    expect(room.sent).toEqual(["score 2:1"]);
  });

  it("sends other commands of a click during the wait after the room took the first", async () => {
    const guard = createRowGuard<string>();
    const room = slowRoom();
    const first = guard.run("m1", "score 2:1", room.perform);
    expect(await guard.run("m1", "score 3:1", room.perform)).toBe("queued");
    expect(guard.phase("m1")).toBe("queued");
    await room.answer(true);
    expect(room.sent).toEqual(["score 2:1", "score 3:1"]);
    expect(guard.phase("m1")).toBe("sending");
    await room.answer(true);
    expect(await first).toBe("sent");
    expect(guard.phase("m1")).toBe("idle");
  });

  it("sends only the last of several clicks during the wait", async () => {
    const guard = createRowGuard<string>();
    const room = slowRoom();
    const first = guard.run("m1", "score 2:1", room.perform);
    await guard.run("m1", "score 3:1", room.perform);
    await guard.run("m1", "score 4:1", room.perform);
    await room.answer(true);
    await room.answer(true);
    await first;
    expect(room.sent).toEqual(["score 2:1", "score 4:1"]);
  });

  it("drops the waiting click when the last click repeats the commands on their way", async () => {
    const guard = createRowGuard<string>();
    const room = slowRoom();
    const first = guard.run("m1", "score 2:1", room.perform);
    await guard.run("m1", "score 3:1", room.perform);
    expect(await guard.run("m1", "score 2:1", room.perform)).toBe("ignored");
    expect(guard.phase("m1")).toBe("sending");
    await room.answer(true);
    await first;
    expect(room.sent).toEqual(["score 2:1"]);
  });

  it("compares commands by their JSON, not by identity", async () => {
    const guard = createRowGuard<object[]>();
    const sent: object[][] = [];
    const answer = Promise.withResolvers<boolean>();
    const perform = (commands: object[]) => {
      sent.push(commands);
      return answer.promise;
    };
    const first = guard.run("m1", [{ type: "undo", matchId: "m1" }], perform);
    expect(await guard.run("m1", [{ type: "undo", matchId: "m1" }], perform)).toBe("ignored");
    answer.resolve(true);
    await first;
    expect(sent).toHaveLength(1);
  });

  it("hands the waiting commands the answer of the commands before, and the first commands none", async () => {
    const guard = createRowGuard<string, string>();
    const previous: (string | null)[] = [];
    const first = Promise.withResolvers<string>();
    const perform = (commands: string, before: string | null) => {
      previous.push(before);
      return commands === "score 2:1" ? first.promise : Promise.resolve(`answer to ${commands}`);
    };
    const run = guard.run("m1", "score 2:1", perform);
    await guard.run("m1", "score 3:1", perform);
    first.resolve("answer v11");
    await run;
    expect(previous).toEqual([null, "answer v11"]);
  });

  it("drops the waiting click when the room refuses the first commands", async () => {
    const guard = createRowGuard<string>();
    const room = slowRoom();
    const first = guard.run("m1", "score 2:1", room.perform);
    await guard.run("m1", "score 3:1", room.perform);
    await room.answer(false);
    expect(await first).toBe("sent");
    expect(room.sent).toEqual(["score 2:1"]);
    expect(guard.busy("m1")).toBe(false);
  });

  it("frees the row and drops the waiting click after an error, so the next click runs", async () => {
    const guard = createRowGuard<string>();
    const ran: string[] = [];
    const failed = guard.run("m1", "score 2:1", () => Promise.reject(new Error("offline")));
    await guard.run("m1", "score 3:1", async (commands) => {
      ran.push(commands);
      return true;
    });
    await expect(failed).rejects.toThrow("offline");
    expect(ran).toEqual([]);
    expect(guard.busy("m1")).toBe(false);
    expect(await guard.run("m1", "score 3:1", async () => true)).toBe("sent");
  });

  it("names the commands of a row on their way and waiting, and none for an idle row", async () => {
    const guard = createRowGuard<string>();
    const room = slowRoom();
    expect(guard.pending("m1")).toEqual([]);
    const first = guard.run("m1", "score 2:1", room.perform);
    expect(guard.pending("m1")).toEqual(["score 2:1"]);
    await guard.run("m1", "score 3:1", room.perform);
    expect(guard.pending("m1")).toEqual(["score 2:1", "score 3:1"]);
    await room.answer(true);
    expect(guard.pending("m1")).toEqual(["score 3:1"]);
    await room.answer(true);
    await first;
    expect(guard.pending("m1")).toEqual([]);
  });

  it("runs another row while one row waits", async () => {
    const guard = createRowGuard<string>();
    const room = slowRoom();
    const first = guard.run("m1", "score 2:1", room.perform);
    expect(await guard.run("m2", "score 0:3", async () => true)).toBe("sent");
    expect(guard.phase("m1")).toBe("sending");
    await room.answer(true);
    await first;
  });

  it("tells the page each phase of a row, also after an error", async () => {
    const changes: [string, string][] = [];
    const guard = createRowGuard<string>({ onChange: (key, phase) => changes.push([key, phase]) });
    const room = slowRoom();
    const first = guard.run("m1", "score 2:1", room.perform);
    await guard.run("m1", "score 3:1", room.perform);
    await room.answer(true);
    await room.answer(true);
    await first;
    await guard.run("m2", "undo", () => Promise.reject(new Error("refused"))).catch(() => {});
    expect(changes).toEqual([
      ["m1", "sending"],
      ["m1", "queued"],
      ["m1", "sending"],
      ["m1", "idle"],
      ["m2", "sending"],
      ["m2", "idle"],
    ]);
  });
});

describe("rowCue", () => {
  const texts = {
    sending: "Wird gespeichert …",
    queued: "Wird gespeichert … Deine Änderung folgt.",
  };

  it.each([
    ["idle", { busy: null, status: null }],
    ["sending", { busy: "true", status: texts.sending }],
    ["queued", { busy: "true", status: texts.queued }],
  ] as const)("shows a %s row as %o", (phase, cue) => {
    expect(rowCue(phase, texts)).toEqual(cue);
  });
});

describe("the version of a command that waits in a row", () => {
  const score = { type: "setScore", matchId: "m1", score: { home: 3, away: 1 } };
  const finish = { type: "finishMatch", matchId: "m1" };
  const start = { type: "startMatch", matchId: "m1" };
  const undo = { type: "undo", matchId: "m1" };
  /** The chain after each command of `sent` was taken, with the answer versions 11, 12, ... */
  const chainOf = (...sent: { type: string }[]) =>
    sent.reduce(
      (chain, command, i) =>
        chainAfter(chain, planSend(chain, command).command, { version: 11 + i }),
      startChain(10),
    );

  it("sends the first command of a click with the version of the click", () => {
    expect(planSend(startChain(10), score)).toEqual({ command: score, expectedVersion: 10 });
    expect(startChain(10).basis).toBeNull();
  });

  it("sends a command after a checked answer with the version of that answer, as its basis", () => {
    expect(planSend(chainOf(score), score)).toMatchObject({ expectedVersion: 11 });
    expect(chainOf(score).basis).toEqual({ version: 11 });
  });

  it.each([
    ["Abpfiff", finish],
    ["Anpfiff", start],
  ])("sends a score after %s with the version of the click, without a basis", (_, first) => {
    expect(planSend(chainOf(first), score)).toMatchObject({ expectedVersion: 10 });
    expect(chainOf(first).basis).toBeNull();
  });

  it("keeps the last checked answer as the basis after an unchecked command", () => {
    expect(planSend(chainOf(score, finish), score)).toMatchObject({ expectedVersion: 11 });
    expect(chainOf(score, finish).basis).toEqual({ version: 11 });
    expect(planSend(chainOf(score, finish, score), score)).toMatchObject({ expectedVersion: 11 });
  });

  it("names the entry of the last answer in an undo, also after an unchecked command", () => {
    expect(planSend(chainOf(finish), undo).command).toEqual({ ...undo, entryVersion: 11 });
    expect(planSend(chainOf(score), undo).command).toEqual({ ...undo, entryVersion: 11 });
  });

  it("names the seen version in the first undo of a run, so the room refuses it after a change", () => {
    expect(planSend(startChain(10), undo).command).toEqual({ ...undo, entryVersion: 10 });
  });

  it("names the entry a failed undo named in the first undo of the next run", () => {
    // The first tap named 10; a live redraw then drew the row at 12 with a helper's goal.
    expect(planSend(startChain(12, 10), undo).command).toEqual({ ...undo, entryVersion: 10 });
  });

  it("names the older version when the row's seen version is older than the failed undo's", () => {
    expect(planSend(startChain(9, 10), undo).command).toEqual({ ...undo, entryVersion: 9 });
  });

  it("names the last answer, not the failed undo's entry, in an undo after a command of the run", () => {
    const chain = chainAfter(startChain(12, 10), score, { version: 13 });
    expect(planSend(chain, undo).command).toEqual({ ...undo, entryVersion: 13 });
  });

  it("sends a score with the seen version also when the row remembers a failed undo", () => {
    expect(planSend(startChain(12, 10), score)).toEqual({ command: score, expectedVersion: 12 });
  });

  it("sends a score after a first undo with the version of the undo's answer", () => {
    expect(chainOf(undo).basis).toEqual({ version: 11 });
    expect(planSend(chainOf(undo), score)).toMatchObject({ expectedVersion: 11 });
  });

  it("takes a named undo after a checked answer as checked", () => {
    expect(planSend(chainOf(score, undo), score)).toMatchObject({ expectedVersion: 12 });
  });

  it("counts as checked exactly the result commands the room checks", () => {
    const types = resultCommandSchema.options.map((option) => option.shape.type.value);
    const withVersion = resultCommandSchema.options
      .filter((option) => "expectedVersion" in option.shape)
      .map((option) => option.shape.type.value);
    expect(types.filter((type) => versionChecked({ type }))).toEqual(withVersion);
    expect(versionChecked({ type: "undo", entryVersion: 11 })).toBe(true);
  });
});

describe("what a results row remembers of a failed undo", () => {
  const undo = { type: "undo", matchId: "m1", entryVersion: 10 };
  const score = { type: "setScore", matchId: "m1", score: { home: 3, away: 1 } };

  it.each([
    ["400 without the room", 400],
    ["a network error or a lost answer", 0],
    ["a server error", 500],
  ])("keeps the entry an undo named after %s", (_, status) => {
    expect(undoNamedAfter(undo, status)).toBe(10);
  });

  it.each([
    ["200: the room took the undo", 200],
    ["409: the room refused it", 409],
  ])("forgets it after %s", (_, status) => {
    expect(undoNamedAfter(undo, status)).toBeNull();
  });

  it.each([0, 200, 400, 409])(
    "forgets it when another command of the row went out (%i)",
    (status) => {
      expect(undoNamedAfter(score, status)).toBeNull();
      expect(undoNamedAfter({ type: "finishMatch" }, status)).toBeNull();
    },
  );

  it("counts only 200 and 409 as an answer that tells what the room did", () => {
    const statuses = [0, 200, 400, 401, 403, 409, 422, 500, 503];
    expect(statuses.filter(definiteAnswer)).toEqual([200, 409]);
  });
});
