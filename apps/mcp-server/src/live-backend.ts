import type { MaterialBackend } from "./backend.js";

/** Properties that must stay synchronous because tools use their value directly. */
const synchronous = new Set<PropertyKey>(["catalog", "permissionMode", "searchCatalog"]);

export type LiveBackendOptions = {
  /** Attempts a native connection; resolves null when Material Maker is not reachable. */
  connect: () => Promise<MaterialBackend | null>;
  /** True while a backend is a live native connection. */
  isLive: (backend: MaterialBackend) => boolean;
  /** Minimum time between reconnection attempts. */
  retryIntervalMs?: number;
  now?: () => number;
  onSwitch?: (live: boolean) => void;
};

/**
 * Wraps the active backend so MaterialPilot (re)connects to Material Maker on demand.
 * Without this, a server started before Material Maker stays offline until the MCP host restarts.
 */
export function createLiveBackend(
  initial: MaterialBackend,
  options: LiveBackendOptions
): MaterialBackend {
  let current = initial;
  let lastAttempt = Number.NEGATIVE_INFINITY;
  let pending: Promise<void> | undefined;
  const interval = options.retryIntervalMs ?? 2_000;
  const now = options.now ?? Date.now;

  const ensure = async (): Promise<void> => {
    if (options.isLive(current)) return;
    if (pending) return pending;
    if (now() - lastAttempt < interval) return;
    lastAttempt = now();
    pending = (async () => {
      try {
        const next = await options.connect();
        if (next && options.isLive(next)) {
          current = next;
          options.onSwitch?.(true);
        }
      } catch {
        // Stay on the current backend; the next call retries after the interval.
      } finally {
        pending = undefined;
      }
    })();
    return pending;
  };

  return new Proxy({} as MaterialBackend, {
    get(_target, property) {
      const value = Reflect.get(current, property, current) as unknown;
      if (synchronous.has(property) || typeof value !== "function") {
        return typeof value === "function" ? (value.bind(current) as unknown) : value;
      }
      return async (...args: unknown[]) => {
        await ensure();
        const method = Reflect.get(current, property, current) as (...a: unknown[]) => unknown;
        return method.apply(current, args);
      };
    },
    set(_target, property, value) {
      return Reflect.set(current, property, value);
    },
    has(_target, property) {
      return property in current;
    }
  });
}
