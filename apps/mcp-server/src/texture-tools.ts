import { createHash, randomUUID } from "node:crypto";
import { writeFile, rename } from "node:fs/promises";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { MaterialPilotError } from "@materialpilot/domain";
import { PermissionPolicy, WorkspacePolicy } from "@materialpilot/security";
import type { ExportArtifact, MaterialBackend, NativePackRequest } from "./backend.js";
import {
  buildBlenderScript,
  buildGodotMaterial,
  exportProfiles,
  materialNameFromPrefix,
  materialSources,
  packedTextureSchema,
  type ExportedTexture,
  type PackedTexture
} from "./export-profiles.js";

function json(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] };
}

const readAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false
};
const editAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false
};

const channelIndex = { r: 0, g: 1, b: 2, a: 3 } as const;

/** Resolves named material sources to Material node indexes for the bridge. */
export function toNativePackRequest(
  prefix: string,
  textures: readonly PackedTexture[],
  size?: number
): NativePackRequest {
  return {
    prefix,
    ...(size === undefined ? {} : { size }),
    textures: textures.map((texture) => ({
      suffix: texture.suffix,
      format: texture.suffix.endsWith(".exr") ? "exr" : "png",
      channels: texture.channels.map((channel) => {
        if ("constant" in channel) return { constant: channel.constant };
        const source = materialSources[channel.source];
        const fallbackIndex = channelIndex[channel.channel];
        return {
          output: source.output,
          input: source.input,
          channel: fallbackIndex,
          invert: channel.invert,
          fallback: source.fallback[fallbackIndex]!
        };
      })
    }))
  };
}

const sizeSchema = z
  .number()
  .int()
  .min(16)
  .max(4096)
  .refine((value) => (value & (value - 1)) === 0, "Size must be a power of two")
  .optional()
  .describe("Export resolution; defaults to the Material node's size");

async function writeTextAtomically(path: string, text: string): Promise<ExportArtifact> {
  const temporary = `${path}.materialpilot-${randomUUID().slice(0, 8)}`;
  await writeFile(temporary, text, "utf8");
  await rename(temporary, path);
  return {
    path,
    mimeType: "text/plain",
    sizeBytes: Buffer.byteLength(text),
    sha256: createHash("sha256").update(text).digest("hex")
  };
}

export function registerTextureTools(
  server: McpServer,
  backend: MaterialBackend,
  policy: PermissionPolicy,
  workspacePolicy: WorkspacePolicy
): string[] {
  const names: string[] = [];

  async function exportPacked(input: {
    projectId: string;
    prefix: string;
    expectedRevision: number;
    idempotencyKey: string;
    overwrite: boolean;
    size?: number | undefined;
    textures: PackedTexture[];
  }): Promise<{ prefix: string; artifacts: ExportArtifact[]; textures: ExportedTexture[] }> {
    // Authorize every target, which also canonicalizes the prefix against the export roots.
    const normalizedPrefix = workspacePolicy
      .authorize(`${input.prefix}${input.textures[0]!.suffix}`, "export", {
        overwrite: input.overwrite
      })
      .slice(0, -input.textures[0]!.suffix.length);
    for (const texture of input.textures) {
      workspacePolicy.authorize(`${normalizedPrefix}${texture.suffix}`, "export", {
        overwrite: input.overwrite
      });
    }
    const suffixes = new Set(input.textures.map((texture) => texture.suffix));
    if (suffixes.size !== input.textures.length) {
      throw new MaterialPilotError("INVALID_REQUEST", "Packed texture suffixes must be unique.");
    }
    const artifacts = await backend.exportPacked(
      input.projectId,
      toNativePackRequest(normalizedPrefix, input.textures, input.size),
      input.expectedRevision,
      input.idempotencyKey,
      input.overwrite
    );
    const textures = input.textures.map((texture) => ({
      role: texture.role,
      path: `${normalizedPrefix}${texture.suffix}`
    }));
    return { prefix: normalizedPrefix, artifacts, textures };
  }

  server.registerTool(
    "material_list_export_profiles",
    {
      description:
        "List engine export profiles (Godot, Unreal, Unity HDRP/URP, Blender) with their channel-packing layouts and normal-map conventions.",
      annotations: readAnnotations,
      _meta: { "materialpilot/safety": { approvalClass: "A0", sideEffects: [] } }
    },
    async () => json(Object.values(exportProfiles))
  );
  names.push("material_list_export_profiles");

  server.registerTool(
    "material_export_profile",
    {
      description:
        "Export the active material for a target engine: renders the Material node, channel-packs (ORM, HDRP mask map, URP metallic-smoothness), flips normal green for DirectX engines, and returns verified artifacts. With godotProjectRoot it also writes an ORMMaterial3D .tres; the blender profile returns a Python snippet that builds a Principled BSDF material.",
      inputSchema: {
        projectId: z.string().min(1),
        profile: z.enum(Object.keys(exportProfiles) as [string, ...string[]]),
        prefix: z.string().min(1).describe("Absolute path prefix, e.g. C:/game/textures/brick"),
        expectedRevision: z.number().int().nonnegative(),
        idempotencyKey: z
          .string()
          .min(8)
          .max(200)
          .default(() => randomUUID()),
        overwrite: z.boolean().default(false),
        size: sizeSchema,
        godotProjectRoot: z
          .string()
          .optional()
          .describe("Godot project folder; writes <prefix>.tres with res:// texture paths"),
        heightScale: z.number().min(0).max(100).optional(),
        approvalToken: z.string().optional()
      },
      annotations: editAnnotations,
      _meta: {
        "materialpilot/safety": {
          approvalClass: "A3",
          sideEffects: ["writes exported textures", "writes engine material files"]
        }
      }
    },
    async (input) => {
      policy.authorize("A3", input.approvalToken);
      const profile = exportProfiles[input.profile]!;
      const result = await exportPacked({ ...input, textures: profile.textures });
      const response: Record<string, unknown> = {
        profile: profile.id,
        normalConvention: profile.normalConvention,
        artifacts: result.artifacts
      };
      if (input.godotProjectRoot) {
        const root = workspacePolicy.authorize(input.godotProjectRoot, "read");
        const materialPath = workspacePolicy.authorize(`${result.prefix}.tres`, "export", {
          overwrite: input.overwrite
        });
        const text = buildGodotMaterial(result.textures, root, {
          ...(input.heightScale === undefined ? {} : { heightScale: input.heightScale })
        });
        response.godotMaterial = await writeTextAtomically(materialPath, text);
      }
      if (profile.id === "blender") {
        response.blenderPython = buildBlenderScript(
          materialNameFromPrefix(result.prefix),
          result.textures,
          input.heightScale === undefined ? {} : { heightScale: input.heightScale }
        );
      }
      return json(response);
    }
  );
  names.push("material_export_profile");

  server.registerTool(
    "material_pack_channels",
    {
      description:
        "Render the active material and write custom channel-packed textures. Each channel takes a material source (albedo, metallic, roughness, emission, normal, occlusion, height, sss) and component, optionally inverted (roughness to smoothness, normal green flip), or a constant. Unconnected sources use PBR defaults.",
      inputSchema: {
        projectId: z.string().min(1),
        prefix: z.string().min(1),
        textures: z.array(packedTextureSchema).min(1).max(16),
        expectedRevision: z.number().int().nonnegative(),
        idempotencyKey: z
          .string()
          .min(8)
          .max(200)
          .default(() => randomUUID()),
        overwrite: z.boolean().default(false),
        size: sizeSchema,
        approvalToken: z.string().optional()
      },
      annotations: editAnnotations,
      _meta: {
        "materialpilot/safety": { approvalClass: "A3", sideEffects: ["writes exported textures"] }
      }
    },
    async (input) => {
      policy.authorize("A3", input.approvalToken);
      const result = await exportPacked(input);
      return json(result.artifacts);
    }
  );
  names.push("material_pack_channels");

  return names;
}
