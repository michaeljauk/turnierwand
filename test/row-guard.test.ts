import { describe, expect, it } from "vitest";
import { createRowGuard } from "../public/js/detail/row-guard.js";

describe("createRowGuard", () => {
  it("ignores a second action of a row while the first waits for its answer", async () => {
    const guard = createRowGuard();
    const answer = Promise.withResolvers<void>();
    const first = guard.run("m1", () => answer.promise);
    const ran: string[] = [];
    expect(await guard.run("m1", async () => ran.push("second"))).toBe(false);
    expect(guard.busy("m1")).toBe(true);
    answer.resolve();
    expect(await first).toBe(true);
    expect(guard.busy("m1")).toBe(false);
    expect(ran).toEqual([]);
  });

  it("frees the row after an error, so the next click runs", async () => {
    const guard = createRowGuard();
    await expect(guard.run("m1", () => Promise.reject(new Error("offline")))).rejects.toThrow(
      "offline",
    );
    expect(guard.busy("m1")).toBe(false);
    expect(await guard.run("m1", async () => {})).toBe(true);
  });

  it("runs another row while one row waits", async () => {
    const guard = createRowGuard();
    const answer = Promise.withResolvers<void>();
    const first = guard.run("m1", () => answer.promise);
    expect(await guard.run("m2", async () => {})).toBe(true);
    answer.resolve();
    await first;
  });

  it("tells the page when a row starts and stops waiting, also after an error", async () => {
    const changes: [string, boolean][] = [];
    const guard = createRowGuard({ onChange: (key, busy) => changes.push([key, busy]) });
    await guard.run("m1", async () => {});
    await guard.run("m2", () => Promise.reject(new Error("refused"))).catch(() => {});
    expect(changes).toEqual([
      ["m1", true],
      ["m1", false],
      ["m2", true],
      ["m2", false],
    ]);
  });
});
