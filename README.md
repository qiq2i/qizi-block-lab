# Giant Block Parser

**English** | [简体中文](README.zh-CN.md)

Voxelize Minecraft **Java Edition 26.2** block models / blockstates into 16×16×16 RGB voxels, then match those voxel colors back to full blocks ("voxelize to blocks"); or replace every block in a structure with its corresponding 16³ giant block and directly generate a **Bedrock Edition (BE 1.21.130 constant semantics)** LevelDB world save.

Current form: **Web app (`web/`, TypeScript + Vite + Three.js, fully static)** + **Python reference implementation (CLI and data generation in this directory)**.
The canonical IR is keyed by Java Edition names; inputs and outputs support both Java Edition and Bedrock Edition (structure files, Bedrock `.mcworld`, and Java 26.3 world saves).

**Online sites**
- **GitHub Pages**: https://qiq2i.github.io/qizi-block-lab/ — site brand "Qizi Block Lab" (棋孜方块工坊); everything runs locally in the browser and files are never uploaded. Pushing to `main` triggers `.github/workflows/deploy-pages.yml` to build `web/dist` and deploy.
- **Cloud server**: served under the `/giantizer/` subpath of the main site "Qizi's Nest" (棋孜小窝): `http://106.52.14.198/giantizer/` (will switch to `https://qizilab.cn/giantizer/` once ICP filing completes). The same `web/dist` is published to both the cloud server and GitHub Pages, and future updates are synced to both.

## Environment and dependencies

| Item | Description |
|---|---|
| Workspace | `d:/Game/Minecraft/工具/JAVA版jar/巨大化方块解析器` |
| Python | `D:/Program/python/3.13.2/python` (dependencies: `numpy`, `Pillow`, `nbtlib 2.0.4`) |
| Shell | Windows PowerShell; set `$env:PYTHONIOENCODING='utf-8'` before printing Chinese |
| Java resource pack | `../26.2` (extracted Java 26.2 resource pack; `world_version = 4903` in `version.json`); override with the `GIANT_JAVA_PACK` environment variable |
| Other external resources | `../ban_blocks.json`, `../参考信息/` (structure samples, empty save template, workshop reference source), `../docs/` (includes `CODING_STYLE.md`) |

All path constants live in `giant_block/paths.py`; do not hard-code relative paths in business code.

## Quick start

```powershell
$env:PYTHONIOENCODING='utf-8'
$py = 'D:/Program/python/3.13.2/python'

# 1) Parse a structure and report it (prints canonical IR text)
& $py main.py mcstructure jxfk_ck1

# 2) Giantize a structure → Bedrock save (supports both .mcstructure and Java .nbt)
& $py main.py mcstructure fish1 --save           # → output/saves/fish1/
& $py main.py mcstructure path/to/model.nbt --save

# 3) Voxelize a single block / export a structure block
& $py main.py blockstate acacia_button --json --structure          # Bedrock .mcstructure
& $py main.py blockstate acacia_button --json --structure-java     # Java .nbt
& $py main.py blockstate brick_block --bedrock --json              # Bedrock / NetEase id input
& $py main.py blockstate acacia_button --html                      # 3D preview HTML (debugging)

# 4) Batch processing (all Java blockstates)
& $py main.py batch --json            # all voxel JSON → data/voxels/<id>/
& $py main.py batch --structure       # existing JSON → Bedrock structure blocks → output/structures/
& $py main.py batch --structure-java  # existing JSON → Java structure blocks → output/structures/
& $py main.py batch --all             # JSON + HTML + Bedrock structures

# 5) Dataset indexes
& $py main.py colors [--tint]         # data/voxels/block_colors.json
& $py main.py full_blocks             # data/voxels/full_blocks.json
& $py main.py all_blocks              # data/voxels/all.json

# 6) Tests and verification
& $py -m unittest tests.test_ir tests.test_mcstructure_parser tests.test_leveldb_mcpe
& $py tools/verify_save.py            # verify output/saves/fish1
```

CLI argument descriptions are also in the module docstring (`& $py main.py --help`).

## Deployment (GitHub Pages and cloud server)

- **GitHub Pages**: repository https://github.com/qiq2i/qizi-block-lab (public); `web/dist` is not committed (see `.gitignore`) and is built by GitHub Actions with `npm ci && npm run build`. Workflow `.github/workflows/deploy-pages.yml` runs on pushes to `main` that touch `web/**` or the workflow itself, or manually via `workflow_dispatch`: build → `actions/upload-pages-artifact` → `actions/deploy-pages`. Site URL: https://qiq2i.github.io/qizi-block-lab/ (Vite `base: './'` + hash routing works naturally under a `/<repo>/` subpath, with no 404 fallback needed).
- **Cloud server (Tencent Cloud Lighthouse, Guangzhou)**: the main site "Qizi's Nest" is a separate project deployed at `/var/www/site` (owned by `webuser`). This tool's entire `web/dist` is deployed to `/var/www/site/giantizer/`, and the main site's "Open tool" button points to `./giantizer/#/tools/giantizer`; once ICP filing is approved it will be served at `https://qizilab.cn/giantizer/`. Nginx notes:
  - `/giantizer/` has its own CSP: the built `index.html` contains inline initialization scripts for theme/language, so inline `script-src 'self' 'unsafe-inline'` and `style-src 'self' 'unsafe-inline'` are allowed, along with `worker-src 'self' blob:` and `data: blob:` in `img-src`.
  - `location ^~ /giantizer/save-template/` must bypass the global `.log` deny rule (the Bedrock/Java save template contains LevelDB WAL `db/000005.log`; if denied, save generation fails).
  - `gzip_types` includes `application/octet-stream` so `data/block-models.bin` (4.9 MB) is compressed in transit (about 1.1 MB); hashed assets under `/giantizer/assets/` are cached for 30 days, while pages and data use `no-cache` with revalidation.
  - Local one-click sync script: `../../../云服务器/deploy_sites.sh` (`--nginx` also uploads and reloads the config after backing up the old one); local Nginx config copy: `../../../云服务器/qizixiaowo.nginx.conf`. The main site and this tool are maintained as separate projects; do not overwrite each other during deployment.
- **Local reproduction**: `cd web && npm ci && npm run build`. CI only builds (`tsc --noEmit && vite build`) and does not run `npm test`: the tests depend on local Python, the `../26.2` resource pack, and voxel caches generated on demand.
- **Not committed to the repository**: `output/` (~1.1 GB of generated artifacts, including a 691 MB log), `web/node_modules`, `web/dist`, `web/.cache`, `.workbuddy/`, `.codebuddy/`, and Python caches.

## Project layout

```
巨大化方块解析器/
├── main.py                  # CLI entry (model/blockstate/batch/colors/full_blocks/all_blocks/mcstructure)
├── giant_block/             # Core package (layered by pipeline)
│   ├── paths.py             # All path constants (project/workspace/resource pack/data/output)
│   ├── ir.py                # Canonical IR: CanonicalBlock (Java id+states), StructureGrid, naming rules
│   ├── adapters.py          # Java/Bedrock ↔ IR adapters (block ids, structure IO, edition dispatch)
│   ├── java/                # Java 26.2 resource loading + block model voxelization
│   │   ├── voxelizer.py     #   model/blockstate → 16³ voxels (original main.py logic)
│   │   ├── blockstate_loader.py / model_loader.py / texture_manager.py
│   │   ├── geometry.py / rasterizer.py / sampler.py / voxel_buffer.py / model_renderer.py
│   ├── structure/           # Structure files and voxels → blocks
│   │   ├── mcstructure.py   #   Bedrock .mcstructure parser/writer (SourceBlock/SourceStructure)
│   │   ├── java_structure.py#   Java .nbt structure IO + 16³ RGB → Java structure
│   │   └── structure_builder.py  # 16³ RGB → nearest-color blocks → Bedrock .mcstructure
│   └── bedrock/             # Bedrock mapping and saves
│       ├── block_mapper.py  #   source block/IR → voxel JSON → color matching → Bedrock names (connections/chests/beds/torches/doors)
│       ├── nbt.py           #   little-endian NBT serialization (works around nbtlib 2.0.4 byte-order bug)
│       ├── leveldb.py       #   LevelDB WAL read/write (CRC32C combining acceleration, streaming writes)
│       └── save_builder.py  #   save template → subchunks → level.dat/levelname.txt
├── tests/                   # Unit tests: test_ir.py / test_mcstructure_parser.py / test_leveldb_mcpe.py
├── tools/verify_save.py     # Item-by-item verification of the fish1 save
├── dev/                     # Debug/historical scripts + Windows desktop helper dev/win_ui.ps1
├── data/voxels/             # Only all/block_colors/full_blocks indexes are kept; full variants are generated on demand into web/.cache/voxels or rebuilt via main.py batch
└── output/
    ├── structures/          # Single-block voxelized structures (.mcstructure 10k+, a few .nbt)
    └── saves/               # Giantized Bedrock saves (fish1 / jxfk_ck1 / jvfk_ys)
```

## Documentation index

- **`docs/PROJECT_SUMMARY.md`** — holistic project summary: positioning, feature overview, architecture, deployment, verification status, known limitations, and roadmap (Chinese; best quick overview).
- **`AGENTS.md`** — context, rules, verified facts, and TODOs for AI assistants (WorkBuddy, etc.) taking over this project (**read this first**; written in Chinese).
- `docs/ARCHITECTURE.md` — module responsibilities, the three pipelines, file formats, and pitfalls (Chinese).
- `docs/IR_SPEC.md` — canonical IR naming rules and Java/Bedrock adapter rules (Java-centric; Chinese).
- `docs/STATUS.md` — current completeness, known limitations, and the Web roadmap (Chinese).
- `docs/TESTING.md` — unit test/verification commands and the Windows Bedrock in-game test workflow and status (Chinese).

## License

- **Code (MIT)**: original code and documentation in `giant_block/`, `main.py`, `tools/*.py`, `tests/`, TS/HTML under `web/src/`, `web/index.html`, `web/tests/`, `.github/`, `docs/`, and scripts are licensed under the **MIT License**; see [`LICENSE`](LICENSE) for the full text.
- **Minecraft assets (not covered by MIT)**: `web/public/data/block-atlas.png`, `web/public/data/block-models.bin`, `web/src/data/*.json` (derived color/variant/model/texture-mapping data), `web/public/examples/*.nbt`, `web/public/save-template/**`, `tools/data/hardcoded_models.json`, `data/voxels/*.json`, `dev/test_textures/*`, etc. are copyright Mojang Studios / Microsoft. They are included only for local preview and format conversion, and are distributed with this repository solely as required to run the site; see [`NOTICE`](NOTICE). They will be removed upon notice from the rights holder.
- **Third-party dependencies**: `three`, `fflate`, `Vite`, `Vitest` (MIT), `TypeScript` (Apache-2.0), etc.; see `web/package.json` and their respective licenses.
- **Disclaimer**: This is an independent implementation and an unofficial Minecraft product, not affiliated with Mojang Studios, Microsoft, or NetEase. It is intended for learning and non-commercial use only.
