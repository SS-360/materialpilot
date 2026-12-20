# Changelog

All notable changes use Keep a Changelog conventions.

## [Unreleased]

### Added

- Material Maker 1.8 support. The generated catalog now comes from the 1.8 node library (399
  descriptors) and tags each node with the release that introduced it: Trimsheet, Crop, Set Alpha,
  Gaussian Blur HQ (+X/Y), and Clouds Noise 2 require 1.8. Tiler and Splatter expose 1.8's
  instance-center outputs.
- Built-in `mm.workflow.auto-export` descriptor for 1.8's Auto Export node (filesystem safety class).
- `catalog extract --material-maker-version <v> --baseline <older-node-dir>` to regenerate the
  catalog with per-node minimum versions.
- `catalog_search_nodes` filters to the connected release by default and accepts
  `materialMakerVersion`. Creating a node the runtime lacks fails with `NODE_TYPE_UNAVAILABLE`.

- Engine export profiles via `material_export_profile`: Godot (ORM + `ORMMaterial3D` `.tres` with
  `res://` paths), Unreal (ORM, DirectX normal), Unity HDRP (mask map), Unity URP
  (metallic-smoothness), and Blender (returns a Principled BSDF build script).
- `material_pack_channels` for arbitrary channel packing with inversion and constants, backed by
  a new atomic, idempotent `export.pack` bridge method (up to 4096 px).
- `material_list_export_profiles`.
- `MATERIALPILOT_WORKSPACE_ROOTS` adds save and export roots beyond the working directory.
- Auto-reconnect: the server now connects to Material Maker on demand (throttled to every 2 s)
  instead of staying offline when Material Maker starts after the MCP host.
- Trim sheets: `texture_plan_trimsheet` (world-size, pixel, or weighted strips to snapped bands,
  node fractions, and UV ranges in both conventions) and `workflow_build_trimsheet` (1.8 Trimsheet
  node with one wired input per strip, one atomic patch). `node.create` accepts `genericSize` for
  variadic nodes.
- `material_enable_live_link`: 1.8 Auto Export nodes that re-save chosen channels beside the
  `.ptex` on every change, for live texture links into Godot or Blender.
- `texture_texel_density` and `texture_estimate_vram` (BCn/ASTC/ETC2/uncompressed, mips, budgets).

### Fixed

- The bridge now reports the real Material Maker release from `application/config/actual_release`
  instead of always falling back to "1.7".
- The catalog extractor tolerates trailing commas, which Godot accepts and 1.8's
  `smooth_curvature2.mmg` uses. Unlabelled outputs get a display label from their shader expression.

## [0.1.0] - 2026-07-17

### Added

- Initial MaterialPilot monorepo, domain SDK, graph engine, validator, security policy, bridge protocol, native addon, MCP server, CLI, fixtures, and documentation.
- Authenticated native Material Maker 1.7 bridge with canonical snapshots, atomic graph patches, dry-run rollback, revision checks, idempotency, and native undo/redo integration.
- Godot 4.7 and full Material Maker application contract tests, standalone release packaging, SBOM, and SHA-256 verification.
- Bounded in-memory PNG rendering for live node outputs through `preview_render_node_output`.
- Expanded the negotiated MCP surface from 28 to 138 schema-defined, safety-annotated tools across
  project, graph, catalog, node, connection, transaction, layout, PBR, preview, diagnostics,
  performance, and procedural texture workflows.
- Added rollback-safe, idempotent native material project creation with multi-tab project listing
  and persistent unsaved tab names.
- Added native workflows for cracked stone, basalt, sandstone, lava, and oxidized-metal materials.
- Expanded the negotiated MCP surface to 143 tools with policy-constrained native project save,
  immutable named recovery snapshots, sphere/plane material previews, and verified Blender-profile
  PBR export.
- Added a generated Material Maker 1.7 catalog containing 392 unique native node descriptors,
  including subgraph ports and remote-control parameters.
- Added stable graph-patch and PTEX round trips for graph comments and linked remote controls.
- Added an end-to-end abandoned industrial floor workflow with variants, artifact verification, and
  smoke-test mode.

### Fixed

- Restored builds after the development-tool update by keeping TypeScript within
  `typescript-eslint`'s supported 6.x range and explicitly loading Node type declarations, and
  aligned the CLI, package metadata, CI minimum-version coverage, and installation guidance with
  the Node.js 22.13.0 minimum required by the pnpm 11 toolchain and Commander 15.
- Gated node previews, 3D material previews, and Blender export on the presence of a real Godot
  rendering device so headless sessions return `CAPABILITY_NOT_AVAILABLE` instead of invalid shader
  output or missing-material textures.
- Added native test preflight checks for stale installed bridge files and split renderer verification
  into deterministic headless capability checks and GPU-backed windowed preview/export checks.
- Made the abandoned-industrial-floor production workflow honor `MATERIALPILOT_RUNTIME_FILE`,
  allowing isolated authenticated bridge sessions instead of forcing the default user record.
- Replaced the Blender bridge's UI-oriented export call with bounded, project-local rendering of
  connected Material channels, temporary-file publication, and post-write hash verification so
  automation cannot hang on Material Maker's unrelated global preview render queue.
- Corrected the industrial-floor Normal Map recipe to use the native direct-sampling path within
  its supported strength range, and added decoded PNG channel-variance verification that rejects
  effectively flat normal previews.
- Made Godot stable node IDs byte-for-byte compatible with the TypeScript domain model.
- Removed serialized array positions from stable connection IDs and enabled deletion by public ID.
- Made non-deletable Material output removal fail explicitly instead of returning a successful no-op.
- Normalized native temporary ID mappings against the planned or committed snapshot.
- Translated public node IDs and named ports to native selectors before applying a patch.
- Round-tripped Material Maker gradients between native `type/points/pos` values and stable
  `kind/stops` values.
- Matched Material Maker 1.7 Material port ordering and documented its writable native parameters.
- Eliminated false validation warnings for Material and Normal Map native parameters.
- Preserved leaf parameter updates in native Material Maker undo/redo entries and kept project IDs
  stable when an unsaved material is first saved.
