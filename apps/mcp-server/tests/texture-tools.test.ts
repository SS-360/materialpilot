import { mkdtempSync, readFileSync, mkdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { InMemoryBackend, type MaterialBackend, type NativePackRequest } from "../src/backend.js";
import {
  buildBlenderScript,
  buildGodotMaterial,
  exportProfiles,
  toGodotResourcePath
} from "../src/export-profiles.js";
import { createMaterialPilotServer, workspaceRootsFromEnvironment } from "../src/server.js";
import { toNativePackRequest } from "../src/texture-tools.js";

describe("export profiles", () => {
  it("packs Godot ORM as AO, roughness, metallic", () => {
    const orm = exportProfiles.godot!.textures.find((texture) => texture.role === "orm")!;
    const request = toNativePackRequest("/x/brick", [orm]);
    expect(request.textures[0]!.channels).toEqual([
      { output: 9, input: 5, channel: 0, invert: false, fallback: 1 },
      { output: 13, input: 2, channel: 0, invert: false, fallback: 1 },
      { output: 12, input: 1, channel: 0, invert: false, fallback: 0 }
    ]);
  });

  it("flips the normal green channel for Unreal only", () => {
    const green = (profile: string) =>
      exportProfiles[profile]!.textures.find((texture) => texture.role === "normal")!.channels[1];
    expect(green("unreal")).toMatchObject({ source: "normal", channel: "g", invert: true });
    expect(green("godot")).toMatchObject({ source: "normal", channel: "g", invert: false });
    expect(green("unity_hdrp")).toMatchObject({ invert: false });
  });

  it("stores smoothness as inverted roughness in the HDRP mask map alpha", () => {
    const mask = exportProfiles.unity_hdrp!.textures.find((texture) => texture.role === "mask")!;
    expect(mask.channels[3]).toMatchObject({ source: "roughness", invert: true });
    expect(mask.channels[2]).toEqual({ constant: 1 });
  });

  it("writes an ORMMaterial3D with res:// paths", () => {
    const root = join("/", "game");
    const text = buildGodotMaterial(
      [
        { role: "albedo", path: join(root, "tex", "brick_albedo.png") },
        { role: "orm", path: join(root, "tex", "brick_ORM.png") },
        { role: "normal", path: join(root, "tex", "brick_normal.png") }
      ],
      root
    );
    expect(text).toContain('[gd_resource type="ORMMaterial3D" load_steps=4 format=3]');
    expect(text).toContain('path="res://tex/brick_ORM.png"');
    expect(text).toContain("normal_enabled = true");
    expect(() => toGodotResourcePath(root, join("/", "elsewhere", "a.png"))).toThrow(
      /not inside the Godot project/
    );
  });

  it("emits a Blender script that wires ORM green to roughness", () => {
    const script = buildBlenderScript("Brick", [{ role: "orm", path: "/t/brick_ORM.png" }]);
    expect(script).toContain('sep.outputs["Green"], bsdf.inputs["Roughness"]');
    expect(script).toContain('"albedo": None');
  });

  it("parses workspace roots and drops missing folders", () => {
    const existing = mkdtempSync(join(tmpdir(), "mp-root-"));
    const separator = process.platform === "win32" ? ";" : ":";
    expect(workspaceRootsFromEnvironment(`${existing}${separator}/does/not/exist`)).toEqual([
      existing
    ]);
  });
});

describe("material_export_profile tool", () => {
  it("sends a resolved pack request and writes the Godot material", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "mp-godot-")));
    mkdirSync(join(root, "textures"));
    const backend = new InMemoryBackend({ permissionMode: "workspace-autonomous" });
    let sent: NativePackRequest | undefined;
    (backend as unknown as MaterialBackend).exportPacked = (_projectId, request) => {
      sent = request;
      return request.textures.map((texture) => ({
        path: request.prefix + texture.suffix,
        mimeType: "image/png",
        sizeBytes: 1,
        sha256: "0".repeat(64)
      }));
    };
    const { server } = createMaterialPilotServer({
      backend,
      permissionMode: "workspace-autonomous",
      workspaceRoot: root
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "1" });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    const result = (await client.callTool({
      name: "material_export_profile",
      arguments: {
        projectId: "p",
        profile: "godot",
        prefix: join(root, "textures", "brick"),
        expectedRevision: 0,
        godotProjectRoot: root,
        size: 512
      }
    })) as { isError?: boolean; content: Array<{ text: string }> };
    expect(result.isError).not.toBe(true);
    expect(sent?.size).toBe(512);
    expect(sent?.textures.map((texture) => texture.suffix)).toEqual([
      "_albedo.png",
      "_ORM.png",
      "_normal.png",
      "_height.png",
      "_emission.png"
    ]);
    const tres = readFileSync(join(root, "textures", "brick.tres"), "utf8");
    expect(tres).toContain('path="res://textures/brick_albedo.png"');
    await client.close();
    await server.close();
  });
});
