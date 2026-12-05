# 3D Board model kits (Blender)

The miniatures of the Combat Calc's 3D Board (Board → 🧊 3D) and live AR. One kit per army, one Python script per
kit, run by Blender headless. Today: `custodes_kit.py` (Adeptus Custodes, 34 models). Other armies keep the
stand-in shapes of `public/calc/view3d.mjs`.

## Provenance and licence

Every model is **original**: built in code from primitives (boxes, cylinders, spheres, tubes, extruded outlines,
cloth sheets: `kitlib.py`) to read as "a Custodian with a spear on a 40 mm base" at tabletop distance. No scans,
STLs, Tabletop Simulator workshop meshes or other copies of any manufacturer's sculpts are used: this repository
and the app are public, and those are not licensed for redistribution. The scripts and the GLBs they produce are
under the repository's licence (MIT).

A player who has models of their own (a Tabletop Simulator Workshop item, model files they own) can use them in
place of the kit with 🧩 Models in the 3D view (`public/calc/mymodels.mjs`): they download from Steam (or are picked
from the player's files) straight into that browser and are kept there only (IndexedDB). They are never uploaded,
committed, served by this app or put in backups and shared links. The server only looks up which save file a
Workshop id names (`/api/tts-workshop/<id>`: Steam's API cannot be read from a page). Tests use shapes made from
boxes and cylinders (`tests/tts-fixture.mjs`), never anyone's models.

The panel also offers community models: Workshop items other players made, per army (`public/calc/community.mjs`).
The repository holds only their Workshop ids and titles (and fixes for unit names the matcher misses), never their
files: a player who looks one up downloads it from Steam, as above. Do not add model or texture files of those items
(or links to them) here or anywhere the app serves; a separate repository or bucket would still be this app
publishing them.

## Build

Needs Blender 4.2+ (tested with 4.5 LTS), and network for npm (glTF-Transform is installed into a temporary folder):

```bash
cd server && BLENDER=/path/to/blender node tools/build-models.mjs
```

writes `public/calc/models/<kit>.glb` (meshopt-compressed: about a third of the size; gzip on the wire halves it
again) and `<kit>-kit.mjs` (the manifest: which datasheet uses which model, each model's size). Add
`--preview DIR` to also render each kit in rows with Cycles (`DIR/<kit>.png`), to check the shapes. One kit's
script alone: `blender -b --factory-startup --python tools/blender/custodes_kit.py -- --out DIR [--preview
DIR/x.png] [--only id,id]` (`--only` builds just those models, to preview them: it writes no GLB).

## Conventions

- Units are inches. A model faces +X, its left is +Y, up is +Z; its origin is the top of its base, at the base's
  centre (the app draws the base itself). The GLB is +X forward, +Y up.
- One node per model, named by its id; all of a kit's models share its materials. Three are recoloured by the app:
  `cloak` (cloaks, tabards, robes) and `livery` (painted panels on vehicles, walkers and jetbikes: roofs, turrets,
  saddles, tail fins) take the army's colour, so whose model is whose shows; `plume` (crests, topknots) the unit's
  accent. Keep the metals' roughness at 0.35 or more: the app's reflection room mirrors its lights white off a
  smoother flat roof.
- `MODELS` in the kit script maps each model id to its datasheet names (the 11th edition codex names too), the base
  it was built on (mm; `(long, short)` for an oval; `None` for a hull: build it at the real vehicle's size, the app
  draws it at that size on the board's rough vehicle footprint and fits it to a hull size the player measured) and
  its kind. `scene3d.kitOf()` sizes a model from the base it is placed on.

## A kit for another army

1. Write `tools/blender/<army>_kit.py` on `kitlib.py` (copy the shape of `custodes_kit.py`: `MATS`, builders,
   `MODELS`, `main()` writing `<army>.glb` and `<army>-kit.mjs`).
2. Add it to `KITS` in `tools/build-models.mjs`, and run that.
3. Import its manifest in `public/calc/scene3d.mjs` (`KITS`), add the two files to `SHELL` in `public/calc/sw.js`.
