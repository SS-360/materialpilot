import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  MaterialPilotError,
  type GraphNode,
  type GraphOperation,
  type GraphSnapshot
} from "@materialpilot/domain";
import { PermissionPolicy } from "@materialpilot/security";
import type { MaterialBackend } from "./backend.js";
import { estimateVram, gpuFormatBits, planTrimsheet, texelDensity } from "./texture-math.js";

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

const powerOfTwo = z
  .number()
  .int()
  .min(16)
  .max(8192)
  .refine((value) => (value & (value - 1)) === 0, "Must be a power of two");

const stripSchema = z.object({
  name: z.string().min(1).max(80),
  meters: z.number().positive().optional().describe("Strip height in world meters"),
  pixels: z.number().int().positive().optional().describe("Strip height in pixels"),
  weight: z.number().positive().optional().describe("Share of the remaining space"),
  sourceNodeId: z.string().optional().describe("Node whose output fills this strip"),
  sourcePort: z.union([z.string(), z.number().int().nonnegative()]).optional()
});

const planShape = {
  textureSize: powerOfTwo,
  strips: z.array(stripSchema).min(1).max(32),
  texelDensity: z.number().positive().optional().describe("Pixels per meter"),
  snap: z.number().int().min(1).max(64).default(4).describe("Snap strip edges to N pixels"),
  layout: z.enum(["rows", "columns"]).default("rows")
};

/** Material node input names in the stable catalog, keyed by live-link channel. */
const liveLinkChannels = {
  albedo: "albedo",
  metallic: "metallic",
  roughness: "roughness",
  emission: "emission",
  normal: "normal",
  occlusion: "ao",
  height: "depth"
} as const;
type LiveLinkChannel = keyof typeof liveLinkChannels;

function findMaterialNode(snapshot: GraphSnapshot): GraphNode {
  const node = snapshot.nodes.find((candidate) => candidate.typeId === "mm.output.material");
  if (!node) throw new MaterialPilotError("NODE_NOT_FOUND", "The graph has no Material node.");
  return node;
}

function boundsRight(snapshot: GraphSnapshot): { x: number; y: number } {
  if (snapshot.nodes.length === 0) return { x: 0, y: 0 };
  const x = Math.max(...snapshot.nodes.map((node) => node.position.x + (node.size?.width ?? 200)));
  const y = Math.min(...snapshot.nodes.map((node) => node.position.y));
  return { x: x + 160, y };
}

export function registerTextureWorkflowTools(
  server: McpServer,
  backend: MaterialBackend,
  policy: PermissionPolicy
): string[] {
  const names: string[] = [];

  server.registerTool(
    "texture_plan_trimsheet",
    {
      description:
        "Plan a trim sheet: turn strips sized in world meters (with texel density), pixels, or weights into snapped pixel bands, Trimsheet node fractions, and UV ranges (top-down for Godot/Unity/Unreal, bottom-up for Blender). Read-only.",
      inputSchema: planShape,
      annotations: readAnnotations,
      _meta: { "materialpilot/safety": { approvalClass: "A0", sideEffects: [] } }
    },
    async (input) => json(planTrimsheet(input))
  );
  names.push("texture_plan_trimsheet");

  server.registerTool(
    "workflow_build_trimsheet",
    {
      description:
        "Material Maker 1.8+: plan a trim sheet and build it as one atomic patch: a Trimsheet node with one input per strip, sizes set from the plan, and each strip's sourceNodeId wired in. Returns the plan with UV ranges for modeling.",
      inputSchema: {
        projectId: z.string().min(1),
        expectedRevision: z.number().int().nonnegative(),
        idempotencyKey: z
          .string()
          .min(8)
          .max(200)
          .default(() => randomUUID()),
        ...planShape,
        position: z.object({ x: z.number(), y: z.number() }).optional(),
        dryRun: z.boolean().default(false),
        approvalToken: z.string().optional()
      },
      annotations: editAnnotations,
      _meta: { "materialpilot/safety": { approvalClass: "A1", sideEffects: ["mutates graph"] } }
    },
    async (input) => {
      policy.authorize("A1", input.approvalToken);
      const plan = planTrimsheet(input);
      const snapshot = await backend.getSnapshot(input.projectId);
      const parameters: Record<string, number> = { d: input.layout === "rows" ? 1 : 0 };
      for (const strip of plan.strips) parameters[`size${strip.index}`] = strip.fraction;
      const operations: GraphOperation[] = [
        {
          type: "node.create",
          tempId: "trimsheet",
          nodeTypeId: "trimsheet",
          position: input.position ?? boundsRight(snapshot),
          genericSize: plan.strips.length,
          parameters
        }
      ];
      input.strips.forEach((strip, index) => {
        if (!strip.sourceNodeId) return;
        operations.push({
          type: "connection.create",
          fromNodeId: strip.sourceNodeId,
          fromPort: strip.sourcePort ?? 0,
          toNodeId: "trimsheet",
          toPort: index
        });
      });
      const patch = {
        patchVersion: "1" as const,
        projectId: input.projectId,
        expectedRevision: input.expectedRevision,
        idempotencyKey: input.idempotencyKey,
        label: `Build ${plan.strips.length}-strip trim sheet`,
        dryRun: input.dryRun,
        operations,
        validationPolicy: "standard" as const
      };
      const result = input.dryRun
        ? await backend.planPatch(patch)
        : await backend.applyPatch(patch);
      return json({ plan, result });
    }
  );
  names.push("workflow_build_trimsheet");

  server.registerTool(
    "texture_texel_density",
    {
      description:
        "Compute texel density (pixels per meter) for a texture covering a world size, and recommend a power-of-two size or tiling for a target density. Read-only.",
      inputSchema: {
        texturePx: z.number().int().positive(),
        metersPerRepeat: z.number().positive(),
        targetDensity: z.number().positive().optional()
      },
      annotations: readAnnotations,
      _meta: { "materialpilot/safety": { approvalClass: "A0", sideEffects: [] } }
    },
    async (input) => json(texelDensity(input))
  );
  names.push("texture_texel_density");

  server.registerTool(
    "texture_estimate_vram",
    {
      description:
        "Estimate GPU memory for a set of textures (BCn, ASTC, ETC2, or uncompressed, with mip chains), compare against a budget, and suggest compression. Read-only.",
      inputSchema: {
        textures: z
          .array(
            z.object({
              name: z.string().min(1),
              width: z.number().int().positive().max(16384),
              height: z.number().int().positive().max(16384).optional(),
              format: z.enum(Object.keys(gpuFormatBits) as [keyof typeof gpuFormatBits]),
              mipmaps: z.boolean().default(true),
              count: z.number().int().positive().max(10000).default(1)
            })
          )
          .min(1)
          .max(500),
        budgetMiB: z.number().positive().optional()
      },
      annotations: readAnnotations,
      _meta: { "materialpilot/safety": { approvalClass: "A0", sideEffects: [] } }
    },
    async (input) => json(estimateVram(input.textures, input.budgetMiB))
  );
  names.push("texture_estimate_vram");

  server.registerTool(
    "material_enable_live_link",
    {
      description:
        "Material Maker 1.8+: add Auto Export nodes that re-save chosen material channels next to the saved .ptex every time the graph changes. Save the project inside a Godot project (or point Blender at the files) for a live texture link. Requires a saved project.",
      inputSchema: {
        projectId: z.string().min(1),
        expectedRevision: z.number().int().nonnegative(),
        idempotencyKey: z
          .string()
          .min(8)
          .max(200)
          .default(() => randomUUID()),
        baseName: z
          .string()
          .regex(/^[A-Za-z0-9_-]{1,64}$/)
          .describe("File name stem; files are <baseName>_<channel>.png beside the .ptex"),
        channels: z
          .array(z.enum(Object.keys(liveLinkChannels) as [LiveLinkChannel, ...LiveLinkChannel[]]))
          .min(1)
          .default(["albedo", "roughness", "metallic", "normal"]),
        size: z
          .number()
          .int()
          .min(4)
          .max(13)
          .default(10)
          .describe("Power of two exponent; 10 = 1024 px"),
        approvalToken: z.string().optional()
      },
      annotations: editAnnotations,
      _meta: {
        "materialpilot/safety": {
          approvalClass: "A2",
          sideEffects: ["mutates graph", "Material Maker writes PNGs beside the project on change"]
        }
      }
    },
    async (input) => {
      policy.authorize("A2", input.approvalToken);
      const projects = await backend.listProjects();
      const project = projects.find((candidate) => candidate.id === input.projectId);
      if (!project?.path) {
        throw new MaterialPilotError(
          "INVALID_REQUEST",
          "Save the project first: Auto Export writes files relative to the saved .ptex.",
          { repairSuggestion: "Call project_save, then retry." }
        );
      }
      const snapshot = await backend.getSnapshot(input.projectId);
      const material = findMaterialNode(snapshot);
      const operations: GraphOperation[] = [];
      const linked: Array<{ channel: string; file: string }> = [];
      const skipped: string[] = [];
      const origin = { x: material.position.x + 320, y: material.position.y };
      input.channels.forEach((channel) => {
        const port = material.inputs.find(
          (candidate) => candidate.name === liveLinkChannels[channel]
        );
        const connection = port
          ? snapshot.connections.find((candidate) => candidate.toPortId === port.id)
          : undefined;
        if (!connection) {
          skipped.push(channel);
          return;
        }
        const source = snapshot.nodes.find((node) => node.id === connection.fromNodeId)!;
        const sourcePort = source.outputs.find(
          (candidate) => candidate.id === connection.fromPortId
        );
        const file = `${input.baseName}_${channel}.png`;
        const tempId = `live_${channel}`;
        operations.push(
          {
            type: "node.create",
            tempId,
            nodeTypeId: "autoexport",
            position: { x: origin.x, y: origin.y + linked.length * 140 },
            parameters: { size: input.size, filename: file }
          },
          {
            type: "connection.create",
            fromNodeId: source.id,
            fromPort: sourcePort?.index ?? 0,
            toNodeId: tempId,
            toPort: 0
          }
        );
        linked.push({ channel, file });
      });
      if (operations.length === 0) {
        throw new MaterialPilotError(
          "INVALID_REQUEST",
          `None of the requested channels are connected to the Material node: ${skipped.join(", ")}.`
        );
      }
      const result = await backend.applyPatch({
        patchVersion: "1",
        projectId: input.projectId,
        expectedRevision: input.expectedRevision,
        idempotencyKey: input.idempotencyKey,
        label: "Enable live texture link",
        dryRun: false,
        operations,
        validationPolicy: "standard"
      });
      return json({ projectPath: project.path, linked, skipped, result });
    }
  );
  names.push("material_enable_live_link");

  return names;
}
