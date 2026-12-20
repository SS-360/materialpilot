/** Material Maker releases MaterialPilot is tested against, oldest first. */
export const SUPPORTED_MATERIAL_MAKER_VERSIONS = ["1.7", "1.8"] as const;
export const LATEST_MATERIAL_MAKER_VERSION =
  SUPPORTED_MATERIAL_MAKER_VERSIONS[SUPPORTED_MATERIAL_MAKER_VERSIONS.length - 1]!;

function parts(version: string): number[] {
  const match = /^\s*v?(\d+(?:\.\d+)*)/.exec(version);
  return match ? match[1]!.split(".").map(Number) : [];
}

/** Compares dotted Material Maker versions ("1.8", "1.8.0.0"). Unparseable versions sort lowest. */
export function compareMaterialMakerVersions(left: string, right: string): number {
  const a = parts(left);
  const b = parts(right);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return Math.sign(difference);
  }
  return 0;
}

/** True when a runtime version is known and at least `minimum`. Unknown runtimes are permissive. */
export function isMaterialMakerVersionAtLeast(
  runtime: string | null | undefined,
  minimum: string
): boolean {
  if (!runtime || parts(runtime).length === 0) return true;
  return compareMaterialMakerVersions(runtime, minimum) >= 0;
}
