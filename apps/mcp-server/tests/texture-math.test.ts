import { describe, expect, it, vi } from "vitest";
import { InMemoryBackend, type MaterialBackend } from "../src/backend.js";
import { createLiveBackend } from "../src/live-backend.js";
import { estimateVram, planTrimsheet, texelDensity } from "../src/texture-math.js";

describe("planTrimsheet", () => {
  it("converts world sizes with texel density and snaps edges", () => {
    const plan = planTrimsheet({
      textureSize: 2048,
      texelDensity: 512,
      strips: [
        { name: "crown molding", meters: 0.5 },
        { name: "baseboard", meters: 0.25 },
        { name: "planks", weight: 1 }
      ]
    });
    expect(plan.strips.map((strip) => strip.sizePx)).toEqual([256, 128, 1664]);
    expect(plan.strips[0]).toMatchObject({ fraction: 0.125, uvTopDown: [0, 0.125] });
    expect(plan.strips[0]!.uvBottomUp).toEqual([0.875, 1]);
    expect(plan.unusedPx).toBe(0);
    expect(plan.strips.every((strip) => strip.startPx % 4 === 0 && strip.endPx % 4 === 0)).toBe(
      true
    );
  });

  it("scales down and warns when fixed strips overflow", () => {
    const plan = planTrimsheet({
      textureSize: 512,
      strips: [
        { name: "a", pixels: 400 },
        { name: "b", pixels: 400 }
      ]
    });
    expect(plan.strips.at(-1)!.endPx).toBeLessThanOrEqual(512);
    expect(plan.warnings.join(" ")).toMatch(/scaled down/);
  });

  it("requires texel density for meter strips", () => {
    expect(() => planTrimsheet({ textureSize: 512, strips: [{ name: "a", meters: 1 }] })).toThrow(
      /texelDensity/
    );
  });
});

describe("texel density and VRAM", () => {
  it("recommends a power-of-two size for a target density", () => {
    const result = texelDensity({ texturePx: 1024, metersPerRepeat: 2, targetDensity: 1024 }) as {
      pixelsPerMeter: number;
      target: { recommendedTexturePx: number };
    };
    expect(result.pixelsPerMeter).toBe(512);
    expect(result.target.recommendedTexturePx).toBe(2048);
  });

  it("estimates BC7 with mips and flags uncompressed textures", () => {
    const report = estimateVram(
      [
        { name: "albedo", width: 2048, format: "bc7" },
        { name: "raw", width: 1024, format: "rgba8", mipmaps: false }
      ],
      8
    );
    expect(report.textures[0]!.mib).toBeCloseTo(5.333, 2);
    expect(report.textures[1]!.mib).toBe(4);
    expect(report.overBudget).toBe(true);
    expect(report.suggestions[0]).toMatch(/raw: rgba8 is uncompressed/);
  });
});

describe("createLiveBackend", () => {
  it("switches to a native backend once Material Maker becomes reachable", async () => {
    const offline = new InMemoryBackend({ permissionMode: "workspace-autonomous" });
    const native = new InMemoryBackend({ permissionMode: "workspace-autonomous" });
    const liveSet = new Set<MaterialBackend>([native]);
    let clock = 0;
    const connect = vi
      .fn<() => Promise<MaterialBackend | null>>()
      .mockResolvedValueOnce(null)
      .mockResolvedValue(native);
    const backend = createLiveBackend(offline, {
      connect,
      isLive: (candidate) => liveSet.has(candidate),
      retryIntervalMs: 1000,
      now: () => clock
    });
    await backend.listProjects();
    expect(connect).toHaveBeenCalledTimes(1);
    await backend.listProjects();
    expect(connect).toHaveBeenCalledTimes(1); // throttled
    clock = 2000;
    await native.createMaterialProject("Live", "live-project-key");
    const projects = await backend.listProjects();
    expect(connect).toHaveBeenCalledTimes(2);
    expect(projects.map((project) => project.name)).toContain("Live");
    expect(backend.catalog).toBe(native.catalog);
  });
});
