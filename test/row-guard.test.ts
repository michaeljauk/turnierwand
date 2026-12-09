import { describe, expect, it } from "vitest";
import { createRowGuard, rowCue } from "../public/js/detail/row-guard.js";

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
