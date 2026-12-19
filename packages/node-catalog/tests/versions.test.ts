import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  compareMaterialMakerVersions,
  extractMmgCatalog,
  isMaterialMakerVersionAtLeast,
  listMmgNativeIds,
  NodeCatalog,
  parseLenientJson
} from "../src/index.js";

describe("Material Maker versions", () => {
  it("compares dotted releases", () => {
    expect(compareMaterialMakerVersions("1.8", "1.7")).toBe(1);
    expect(compareMaterialMakerVersions("1.8.0.0", "1.8")).toBe(0);
    expect(compareMaterialMakerVersions("1.7", "1.10")).toBe(-1);
  });

  it("treats unknown runtimes as permissive", () => {
    expect(isMaterialMakerVersionAtLeast(null, "1.8")).toBe(true);
    expect(isMaterialMakerVersionAtLeast("offline", "1.8")).toBe(true);
    expect(isMaterialMakerVersionAtLeast("1.7", "1.8")).toBe(false);
  });
});

describe("1.8 catalog", () => {
  const catalog = new NodeCatalog();

  it("includes the 1.8 nodes tagged with their minimum release", () => {
    for (const nativeId of ["trimsheet", "crop", "set_alpha", "gaussian_blur_hq", "autoexport"]) {
      expect(catalog.get(nativeId).compatibility.minMaterialMakerVersion).toBe("1.8");
    }
    expect(catalog.get("perlin").compatibility.minMaterialMakerVersion).toBe("1.7");
  });

  it("hides 1.8 nodes from a 1.7 runtime search", () => {
    const on17 = catalog.search({ query: "trimsheet", materialMakerVersion: "1.7" });
    const on18 = catalog.search({ query: "trimsheet", materialMakerVersion: "1.8" });
    expect(on17.some((node) => node.nativeId === "trimsheet")).toBe(false);
    expect(on18.some((node) => node.nativeId === "trimsheet")).toBe(true);
  });

  it("refuses to hand out nodes the runtime lacks", () => {
    expect(() => catalog.assertAvailable("trimsheet", "1.7")).toThrow(
      /requires Material Maker 1.8/
    );
    expect(catalog.assertAvailable("trimsheet", "1.8").nativeId).toBe("trimsheet");
  });

  it("exposes the splatter instance-center output added in 1.8", () => {
    const outputs = catalog.get("splatter").outputs.map((port) => port.label);
    expect(outputs).toContain("Center UV");
  });
});

describe("extractor", () => {
  it("parses Godot-style trailing commas", () => {
    expect(parseLenientJson('{"a": [1, 2,], "b": "x,]",}')).toEqual({ a: [1, 2], b: "x,]" });
  });

  it("tags nodes missing from the baseline with the source release", async () => {
    const old = mkdtempSync(join(tmpdir(), "mm17-"));
    const current = mkdtempSync(join(tmpdir(), "mm18-"));
    try {
      const node = (name: string) =>
        JSON.stringify({ name, shader_model: { outputs: [{ type: "f", f: "1.0" }] } });
      writeFileSync(join(old, "a.mmg"), node("a"));
      writeFileSync(join(current, "a.mmg"), node("a"));
      writeFileSync(join(current, "b.mmg"), node("b") + "\n");
      const descriptors = await extractMmgCatalog(current, {
        materialMakerVersion: "1.8",
        baselineNativeIds: await listMmgNativeIds(old)
      });
      const byId = Object.fromEntries(
        descriptors.map((d) => [d.nativeId, d.compatibility.minMaterialMakerVersion])
      );
      expect(byId).toEqual({ a: "1.7", b: "1.8" });
    } finally {
      rmSync(old, { recursive: true, force: true });
      rmSync(current, { recursive: true, force: true });
    }
  });
});
