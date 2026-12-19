import { MaterialPilotError } from "@materialpilot/domain";

// ---------------------------------------------------------------------------------------------
// Trimsheet planning
// ---------------------------------------------------------------------------------------------

export type TrimStripRequest = {
  name: string;
  /** Strip height in world meters; needs texelDensity. */
  meters?: number | undefined;
  /** Strip height in pixels. */
  pixels?: number | undefined;
  /** Relative weight when neither meters nor pixels is given. */
  weight?: number | undefined;
};

export type TrimsheetPlanRequest = {
  textureSize: number;
  strips: TrimStripRequest[];
  /** Pixels per meter, used to convert `meters` strips. */
  texelDensity?: number | undefined;
  /** Snap strip edges to this many pixels (4 matches BC block size). */
  snap?: number | undefined;
  /** "rows": strips stacked vertically, each spanning the full width (the usual layout). */
  layout?: "rows" | "columns" | undefined;
};

export type TrimStripPlan = {
  name: string;
  index: number;
  startPx: number;
  endPx: number;
  sizePx: number;
  /** Fraction of the sheet, written to the Trimsheet node's size# parameter. */
  fraction: number;
  /** Texture-space range with 0 at the top (Material Maker, Godot, Unity, Unreal). */
  uvTopDown: [number, number];
  /** Texture-space range with 0 at the bottom (Blender). */
  uvBottomUp: [number, number];
  /** World meters covered at the plan's texel density, when known. */
  worldMeters?: number;
};

export type TrimsheetPlan = {
  textureSize: number;
  layout: "rows" | "columns";
  snap: number;
  texelDensity?: number;
  strips: TrimStripPlan[];
  unusedPx: number;
  warnings: string[];
};

const round = (value: number, places = 6) => Number(value.toFixed(places));

/**
 * Plans a trim sheet: converts world-size, pixel, or weighted strip requests into snapped pixel
 * bands, Trimsheet node fractions, and UV ranges for both texture-space conventions.
 */
export function planTrimsheet(request: TrimsheetPlanRequest): TrimsheetPlan {
  const size = request.textureSize;
  const snap = request.snap ?? 4;
  const layout = request.layout ?? "rows";
  const warnings: string[] = [];
  if (request.strips.length === 0 || request.strips.length > 32) {
    throw new MaterialPilotError("INVALID_REQUEST", "A trim sheet needs 1 to 32 strips.");
  }
  const fixed = request.strips.map((strip) => {
    if (strip.pixels !== undefined) return strip.pixels;
    if (strip.meters !== undefined) {
      if (!request.texelDensity) {
        throw new MaterialPilotError(
          "INVALID_REQUEST",
          `Strip "${strip.name}" is sized in meters, which needs texelDensity (pixels per meter).`
        );
      }
      return strip.meters * request.texelDensity;
    }
    return undefined;
  });
  const fixedTotal = fixed.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  const weighted = request.strips.filter((_, index) => fixed[index] === undefined);
  const weightTotal = weighted.reduce((sum, strip) => sum + (strip.weight ?? 1), 0);
  const remaining = Math.max(0, size - fixedTotal);
  if (fixedTotal > size) {
    warnings.push(
      `Fixed strips need ${Math.round(fixedTotal)} px but the sheet is ${size} px; they were scaled down to fit. Lower the texel density or use a bigger sheet.`
    );
  }
  const scale = fixedTotal > size ? size / fixedTotal : 1;
  const raw = request.strips.map((strip, index) =>
    fixed[index] !== undefined
      ? fixed[index]! * scale
      : weightTotal > 0
        ? (remaining * (strip.weight ?? 1)) / weightTotal
        : 0
  );
  // Snap cumulative edges so rounding never accumulates drift.
  const strips: TrimStripPlan[] = [];
  let cursor = 0;
  let cumulative = 0;
  raw.forEach((value, index) => {
    cumulative += value;
    let end = Math.round(cumulative / snap) * snap;
    end = Math.min(size, Math.max(end, cursor + snap));
    if (index === raw.length - 1 && weighted.length > 0) end = size;
    const sizePx = end - cursor;
    const strip = request.strips[index]!;
    if (strip.meters !== undefined && request.texelDensity) {
      const actual = sizePx / request.texelDensity;
      if (Math.abs(actual - strip.meters) / strip.meters > 0.05) {
        warnings.push(
          `Strip "${strip.name}" covers ${round(actual, 3)} m instead of ${strip.meters} m after fitting and snapping.`
        );
      }
    }
    strips.push({
      name: strip.name,
      index: index + 1,
      startPx: cursor,
      endPx: end,
      sizePx,
      fraction: round(sizePx / size),
      uvTopDown: [round(cursor / size), round(end / size)],
      uvBottomUp: [round(1 - end / size), round(1 - cursor / size)],
      ...(request.texelDensity ? { worldMeters: round(sizePx / request.texelDensity, 4) } : {})
    });
    cursor = end;
  });
  const unusedPx = size - cursor;
  if (unusedPx > 0) {
    warnings.push(
      `${unusedPx} px at the end of the sheet are unused; add a weighted filler strip to use them.`
    );
  }
  return {
    textureSize: size,
    layout,
    snap,
    ...(request.texelDensity ? { texelDensity: request.texelDensity } : {}),
    strips,
    unusedPx,
    warnings
  };
}

// ---------------------------------------------------------------------------------------------
// Texel density
// ---------------------------------------------------------------------------------------------

export type TexelDensityRequest = {
  /** Texture width in pixels. */
  texturePx: number;
  /** World width in meters that one texture repeat covers. */
  metersPerRepeat: number;
  /** Target density in pixels per meter, for a recommendation. */
  targetDensity?: number | undefined;
};

export function texelDensity(request: TexelDensityRequest) {
  const density = request.texturePx / request.metersPerRepeat;
  const result: Record<string, unknown> = {
    pixelsPerMeter: round(density, 3),
    pixelsPerCentimeter: round(density / 100, 4)
  };
  if (request.targetDensity) {
    const exact = request.targetDensity * request.metersPerRepeat;
    const powerOfTwo = 2 ** Math.round(Math.log2(Math.max(1, exact)));
    result.target = {
      pixelsPerMeter: request.targetDensity,
      ratio: round(density / request.targetDensity, 3),
      exactTexturePx: round(exact, 1),
      recommendedTexturePx: Math.min(8192, Math.max(16, powerOfTwo)),
      metersPerRepeatAtCurrentSize: round(request.texturePx / request.targetDensity, 4)
    };
  }
  return result;
}

// ---------------------------------------------------------------------------------------------
// GPU memory
// ---------------------------------------------------------------------------------------------

/** Bits per pixel for common GPU formats (block formats averaged per pixel). */
export const gpuFormatBits = {
  bc1: 4,
  bc3: 8,
  bc4: 4,
  bc5: 8,
  bc6h: 8,
  bc7: 8,
  astc4x4: 8,
  astc6x6: 3.56,
  astc8x8: 2,
  etc2_rgb: 4,
  etc2_rgba: 8,
  r8: 8,
  rg8: 16,
  rgba8: 32,
  rgba16f: 64,
  rgba32f: 128
} as const;
export type GpuFormat = keyof typeof gpuFormatBits;

export type VramTexture = {
  name: string;
  width: number;
  height?: number | undefined;
  format: GpuFormat;
  mipmaps?: boolean | undefined;
  count?: number | undefined;
};

export function estimateVram(textures: readonly VramTexture[], budgetMiB?: number) {
  const rows = textures.map((texture) => {
    const height = texture.height ?? texture.width;
    const base = (texture.width * height * gpuFormatBits[texture.format]) / 8;
    const bytes = base * (texture.mipmaps === false ? 1 : 4 / 3) * (texture.count ?? 1);
    return {
      name: texture.name,
      size: `${texture.width}x${height}`,
      format: texture.format,
      count: texture.count ?? 1,
      mib: round(bytes / 1024 / 1024, 3)
    };
  });
  const totalMiB = round(
    rows.reduce((sum, row) => sum + row.mib, 0),
    3
  );
  const suggestions: string[] = [];
  for (const texture of textures) {
    if (["rgba8", "rgba16f", "rgba32f"].includes(texture.format)) {
      suggestions.push(
        `${texture.name}: ${texture.format} is uncompressed; BC7 (or BC5 for normals, BC4 for single channels) cuts it ${texture.format === "rgba8" ? "4x" : "8x or more"}.`
      );
    }
  }
  return {
    textures: rows,
    totalMiB,
    ...(budgetMiB === undefined
      ? {}
      : {
          budgetMiB,
          overBudget: totalMiB > budgetMiB,
          headroomMiB: round(budgetMiB - totalMiB, 3)
        }),
    suggestions
  };
}
