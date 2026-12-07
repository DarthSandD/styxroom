import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { styxroomHome } from "./home-dir.js";

const legacyName = ".ai-styx";

describe("styxroomHome", () => {
  it("没有任何旧数据时返回 ~/.styxroom", () => {
    const home = mkdtempSync(path.join(tmpdir(), "styxroom-home-"));
    expect(styxroomHome(home)).toBe(path.join(home, ".styxroom"));
  });

  it("只有旧目录时迁移过来，旧位置留链接", () => {
    const home = mkdtempSync(path.join(tmpdir(), "styxroom-home-"));
    mkdirSync(path.join(home, legacyName, "agents"), { recursive: true });
    writeFileSync(path.join(home, legacyName, "styx.sqlite"), "db");
    const result = styxroomHome(home);
    expect(result).toBe(path.join(home, ".styxroom"));
    expect(readFileSync(path.join(result, "styx.sqlite"), "utf8")).toBe("db");
    expect(existsSync(path.join(result, "agents"))).toBe(true);
    expect(lstatSync(path.join(home, legacyName)).isSymbolicLink()).toBe(true);
    expect(readFileSync(path.join(home, legacyName, "styx.sqlite"), "utf8")).toBe("db");
  });

  it("新目录已存在时不动旧目录", () => {
    const home = mkdtempSync(path.join(tmpdir(), "styxroom-home-"));
    mkdirSync(path.join(home, ".styxroom"));
    mkdirSync(path.join(home, legacyName));
    expect(styxroomHome(home)).toBe(path.join(home, ".styxroom"));
    expect(lstatSync(path.join(home, legacyName)).isDirectory()).toBe(true);
  });
});
