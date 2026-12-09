import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { publicFile } from "./site-server";

const PUBLIC_DIR = join(import.meta.dirname, "../../public");

describe("TV site files", () => {
  it("serves a file of public/, also under the build path of the page", () => {
    expect(publicFile("/css/tv.css")).toBe(join(PUBLIC_DIR, "css/tv.css"));
    expect(publicFile("/v/a1b2c3/css/tv.css")).toBe(join(PUBLIC_DIR, "css/tv.css"));
  });

  it("refuses a path that leaves public/, also into a sibling folder with the same prefix", () => {
    expect(publicFile("/../package.json")).toBeNull();
    expect(publicFile("/../public2/css/tv.css")).toBeNull();
    expect(publicFile("/v/a1b2c3/../../public2/css/tv.css")).toBeNull();
  });
});
