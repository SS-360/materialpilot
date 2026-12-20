import { posix, relative, sep, isAbsolute, basename } from "node:path";
import { z } from "zod";
import { MaterialPilotError } from "@materialpilot/domain";

/**
 * Material node outputs MaterialPilot can read, with the Material node input that must be
 * connected for the output to carry data and the value used when it is not.
 * Output and input indexes follow Material Maker's static PBR Material node (1.7 and 1.8).
 */
export const materialSources = {
  albedo: { output: 0, input: 0, fallback: [1, 1, 1, 1] },
  metallic: { output: 12, input: 1, fallback: [0, 0, 0, 1] },
  roughness: { output: 13, input: 2, fallback: [1, 1, 1, 1] },
  emission: { output: 2, input: 3, fallback: [0, 0, 0, 1] },
  normal: { output: 7, input: 4, fallback: [0.5, 0.5, 1, 1] },
  occlusion: { output: 9, input: 5, fallback: [1, 1, 1, 1] },
  height: { output: 8, input: 6, fallback: [0.5, 0.5, 0.5, 1] },
  sss: { output: 5, input: 8, fallback: [0, 0, 0, 1] }
} as const;
export type MaterialSource = keyof typeof materialSources;
const sourceNames = Object.keys(materialSources) as [MaterialSource, ...MaterialSource[]];

export const packChannelSchema = z.union([
  z.object({
    source: z.enum(sourceNames),
    channel: z.enum(["r", "g", "b", "a"]).default("r"),
    invert: z.boolean().default(false)
  }),
  z.object({ constant: z.number().min(0).max(1) })
]);
export type PackChannel = z.infer<typeof packChannelSchema>;

export const packedTextureSchema = z.object({
  suffix: z
    .string()
    .regex(/^[A-Za-z0-9_.-]+\.(png|exr)$/)
    .describe("Appended to the export prefix, e.g. _ORM.png"),
  role: z
    .enum([
      "albedo",
      "orm",
      "mask",
      "metallic_smoothness",
      "normal",
      "height",
      "emission",
      "custom"
    ])
    .default("custom"),
  channels: z.array(packChannelSchema).min(1).max(4),
  srgb: z.boolean().default(false)
});
export type PackedTexture = z.infer<typeof packedTextureSchema>;

export type ExportProfile = {
  id: string;
  label: string;
  description: string;
  normalConvention: "opengl" | "directx";
  textures: PackedTexture[];
};

const src = (
  source: MaterialSource,
  channel: "r" | "g" | "b" | "a" = "r",
  invert = false
): PackChannel => ({ source, channel, invert });
const constant = (value: number): PackChannel => ({ constant: value });

const albedo: PackedTexture = {
  suffix: "_albedo.png",
  role: "albedo",
  srgb: true,
  channels: [src("albedo", "r"), src("albedo", "g"), src("albedo", "b"), src("albedo", "a")]
};
const normalGL: PackedTexture = {
  suffix: "_normal.png",
  role: "normal",
  srgb: false,
  channels: [src("normal", "r"), src("normal", "g"), src("normal", "b")]
};
const normalDX: PackedTexture = {
  suffix: "_normal.png",
  role: "normal",
  srgb: false,
  channels: [src("normal", "r"), src("normal", "g", true), src("normal", "b")]
};
const height: PackedTexture = {
  suffix: "_height.png",
  role: "height",
  srgb: false,
  channels: [src("height")]
};
const emission: PackedTexture = {
  suffix: "_emission.png",
  role: "emission",
  srgb: true,
  channels: [src("emission", "r"), src("emission", "g"), src("emission", "b")]
};
const orm: PackedTexture = {
  suffix: "_ORM.png",
  role: "orm",
  srgb: false,
  channels: [src("occlusion"), src("roughness"), src("metallic")]
};

export const exportProfiles: Record<string, ExportProfile> = {
  godot: {
    id: "godot",
    label: "Godot 4 (ORMMaterial3D)",
    description:
      "Albedo, ORM (R=AO, G=roughness, B=metallic), OpenGL normal, height, emission, plus an ORMMaterial3D .tres when a Godot project root is given.",
    normalConvention: "opengl",
    textures: [albedo, orm, normalGL, height, emission]
  },
  unreal: {
    id: "unreal",
    label: "Unreal Engine 5",
    description:
      "BaseColor, ORM (R=AO, G=roughness, B=metallic), DirectX normal (green flipped), height, emissive.",
    normalConvention: "directx",
    textures: [
      { ...albedo, suffix: "_BaseColor.png" },
      orm,
      { ...normalDX, suffix: "_Normal.png" },
      { ...height, suffix: "_Height.png" },
      { ...emission, suffix: "_Emissive.png" }
    ]
  },
  unity_hdrp: {
    id: "unity_hdrp",
    label: "Unity HDRP",
    description:
      "BaseMap, MaskMap (R=metallic, G=AO, B=detail mask, A=smoothness), OpenGL normal, height, emission.",
    normalConvention: "opengl",
    textures: [
      { ...albedo, suffix: "_BaseMap.png" },
      {
        suffix: "_MaskMap.png",
        role: "mask",
        srgb: false,
        channels: [src("metallic"), src("occlusion"), constant(1), src("roughness", "r", true)]
      },
      { ...normalGL, suffix: "_Normal.png" },
      { ...height, suffix: "_Height.png" },
      { ...emission, suffix: "_Emission.png" }
    ]
  },
  unity_urp: {
    id: "unity_urp",
    label: "Unity URP Lit",
    description:
      "BaseMap, MetallicSmoothness (RGB=metallic, A=smoothness), separate occlusion, OpenGL normal, height, emission.",
    normalConvention: "opengl",
    textures: [
      { ...albedo, suffix: "_BaseMap.png" },
      {
        suffix: "_MetallicSmoothness.png",
        role: "metallic_smoothness",
        srgb: false,
        channels: [src("metallic"), src("metallic"), src("metallic"), src("roughness", "r", true)]
      },
      { suffix: "_Occlusion.png", role: "custom", srgb: false, channels: [src("occlusion")] },
      { ...normalGL, suffix: "_Normal.png" },
      { ...height, suffix: "_Height.png" },
      { ...emission, suffix: "_Emission.png" }
    ]
  },
  blender: {
    id: "blender",
    label: "Blender (Principled BSDF)",
    description:
      "Albedo, ORM, OpenGL normal, height, emission, plus a Python snippet that builds a Principled BSDF material (run it with Blender's execute code tool).",
    normalConvention: "opengl",
    textures: [albedo, orm, normalGL, height, emission]
  }
};

/** Converts an absolute export path to a res:// path inside a Godot project root. */
export function toGodotResourcePath(projectRoot: string, file: string): string {
  const rel = relative(projectRoot, file);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
    throw new MaterialPilotError(
      "PATH_OUTSIDE_WORKSPACE",
      `${file} is not inside the Godot project at ${projectRoot}.`,
      {
        repairSuggestion: "Export into a folder inside the Godot project, or omit godotProjectRoot."
      }
    );
  }
  return `res://${rel.split(sep).join(posix.sep)}`;
}

export type ExportedTexture = { role: PackedTexture["role"]; path: string };

/** Builds an ORMMaterial3D resource (Godot 4 text format) that references exported textures. */
export function buildGodotMaterial(
  textures: readonly ExportedTexture[],
  projectRoot: string,
  options: { heightScale?: number; uvScale?: number } = {}
): string {
  const byRole = new Map(textures.map((texture) => [texture.role, texture.path]));
  const external: Array<{ id: string; path: string }> = [];
  const ref = (role: ExportedTexture["role"]) => {
    const path = byRole.get(role);
    if (!path) return undefined;
    const id = `${external.length + 1}_${role}`;
    external.push({ id, path: toGodotResourcePath(projectRoot, path) });
    return `ExtResource("${id}")`;
  };
  const lines: string[] = [];
  const albedoRef = ref("albedo");
  const ormRef = ref("orm");
  const normalRef = ref("normal");
  const heightRef = ref("height");
  const emissionRef = ref("emission");
  if (albedoRef) lines.push(`albedo_texture = ${albedoRef}`);
  if (ormRef) lines.push(`orm_texture = ${ormRef}`);
  if (normalRef) lines.push("normal_enabled = true", `normal_texture = ${normalRef}`);
  if (heightRef)
    lines.push(
      "heightmap_enabled = true",
      `heightmap_scale = ${options.heightScale ?? 1}`,
      "heightmap_deep_parallax = true",
      `heightmap_texture = ${heightRef}`
    );
  if (emissionRef) lines.push("emission_enabled = true", `emission_texture = ${emissionRef}`);
  if (options.uvScale && options.uvScale !== 1) {
    lines.push(`uv1_scale = Vector3(${options.uvScale}, ${options.uvScale}, ${options.uvScale})`);
  }
  const header = `[gd_resource type="ORMMaterial3D" load_steps=${external.length + 1} format=3]`;
  const resources = external.map(
    (entry) => `[ext_resource type="Texture2D" path="${entry.path}" id="${entry.id}"]`
  );
  return [header, "", ...resources, "", "[resource]", ...lines, ""].join("\n");
}

/** Python for Blender's bpy that builds a Principled BSDF material from exported textures. */
export function buildBlenderScript(
  materialName: string,
  textures: readonly ExportedTexture[],
  options: { heightScale?: number } = {}
): string {
  const byRole = Object.fromEntries(textures.map((texture) => [texture.role, texture.path]));
  const literal = (value: string | undefined) =>
    value === undefined ? "None" : JSON.stringify(value);
  return `import bpy

name = ${JSON.stringify(materialName)}
paths = {
    "albedo": ${literal(byRole.albedo)},
    "orm": ${literal(byRole.orm)},
    "normal": ${literal(byRole.normal)},
    "height": ${literal(byRole.height)},
    "emission": ${literal(byRole.emission)},
}
mat = bpy.data.materials.get(name) or bpy.data.materials.new(name)
mat.use_nodes = True
nt = mat.node_tree
nt.nodes.clear()
out = nt.nodes.new("ShaderNodeOutputMaterial"); out.location = (600, 0)
bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled"); bsdf.location = (250, 0)
nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

def tex(key, y, non_color=True):
    if not paths[key]:
        return None
    node = nt.nodes.new("ShaderNodeTexImage")
    node.image = bpy.data.images.load(paths[key], check_existing=True)
    node.image.colorspace_settings.name = "Non-Color" if non_color else "sRGB"
    node.location = (-500, y)
    return node

albedo = tex("albedo", 300, non_color=False)
if albedo:
    nt.links.new(albedo.outputs["Color"], bsdf.inputs["Base Color"])
    nt.links.new(albedo.outputs["Alpha"], bsdf.inputs["Alpha"])
orm = tex("orm", 0)
if orm:
    sep = nt.nodes.new("ShaderNodeSeparateColor"); sep.location = (-200, 0)
    nt.links.new(orm.outputs["Color"], sep.inputs["Color"])
    nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
    nt.links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])
normal = tex("normal", -300)
if normal:
    nmap = nt.nodes.new("ShaderNodeNormalMap"); nmap.location = (-200, -300)
    nt.links.new(normal.outputs["Color"], nmap.inputs["Color"])
    nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
height = tex("height", -600)
if height:
    disp = nt.nodes.new("ShaderNodeDisplacement"); disp.location = (250, -500)
    disp.inputs["Scale"].default_value = ${options.heightScale ?? 0.1}
    nt.links.new(height.outputs["Color"], disp.inputs["Height"])
    nt.links.new(disp.outputs["Displacement"], out.inputs["Displacement"])
emission = tex("emission", -900, non_color=False)
if emission:
    nt.links.new(emission.outputs["Color"], bsdf.inputs["Emission Color"])
    bsdf.inputs["Emission Strength"].default_value = 1.0
print("MaterialPilot built", mat.name)
`;
}

export function materialNameFromPrefix(prefix: string): string {
  return basename(prefix).replaceAll(/[^A-Za-z0-9_-]+/g, "_") || "MaterialPilot";
}
