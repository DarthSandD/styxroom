// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import { migrateLegacyStorage } from "./storage-migration";

describe("migrateLegacyStorage", () => {
  it("把旧前缀的键搬到新前缀，已有的新值不覆盖", () => {
    localStorage.clear();
    localStorage.setItem("ai-styx.username", "rd");
    localStorage.setItem("ai-styx.theme", "dark");
    localStorage.setItem("styxroom.theme", "light");
    localStorage.setItem("other", "keep");
    migrateLegacyStorage(localStorage);
    expect(localStorage.getItem("styxroom.username")).toBe("rd");
    expect(localStorage.getItem("styxroom.theme")).toBe("light");
    expect(localStorage.getItem("ai-styx.username")).toBeNull();
    expect(localStorage.getItem("ai-styx.theme")).toBeNull();
    expect(localStorage.getItem("other")).toBe("keep");
  });
});
