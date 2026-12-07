# Wattson Live: third-party assets

Every file is stored locally in `public/live/` (no runtime downloads from external URLs). They were reduced to the size the walk-through needs.

## Human models and animations (`models/`)

| File | Source | Licence |
|---|---|---|
| `employee.glb`, `employee_b/c/d.jpg` | Mixamo character **"Michelle"** (Adobe Mixamo, via the three.js example assets `examples/models/gltf/Michelle.glb`). With our own scripts, the clothing texture was repainted by region into business clothing: a navy suit with a white shirt and tie for the visitor, business variants b/c/d, technician workwear (`employee_tech.jpg`) and a security uniform (`employee_security.jpg`). The geometry was also changed: the headphones and glasses were removed and the two large hair puffs were made into short hair. The T-pose clip is kept. | Adobe Mixamo: free, royalty-free use of characters and animations in personal, commercial and non-profit projects. Redistribution as stand-alone assets is not allowed; they are used only inside this application. |
| `motion.glb` | Mixamo **"X Bot"** skeleton with the `idle`, `walk` and `run` motions (three.js example `Xbot.glb`). At runtime these motions are retargeted onto the character's skeleton (`explore/humans.tsx`). The seated pose is derived from the same idle motion. | Adobe Mixamo (as above) |

## PBR textures (`tex/`), from ambientCG, CC0 1.0 (public domain)

Each texture set comes from https://ambientcg.com/ and was downsized to 512–1024 px. Only the Color, NormalGL and Roughness maps are kept.

| Set | Used for |
|---|---|
| Marble012 | lobby and corridor stone floors, stone panels and columns |
| Carpet016 | open-office carpet |
| WoodFloor051 | meeting rooms and private offices |
| Wood049 | doors, wall panels, desks |
| PaintedPlaster017 | painted walls |
| OfficeCeiling005 | suspended ceiling (normal and roughness maps only) |
| Concrete034 | technical rooms |
| Tiles074 | staff kitchens |
| Metal009 | lift doors, ducts |
| Leather037 | lobby and meeting-room seating |
| Fabric026 | office chairs, sofas, blinds |

## Brand marks (`brand/`)

- `socar.png`: the SOCAR logo, from the project owner's own copy (`Logo_of_SOCAR.png`), downsized with its proportions unchanged. It appears in the lobby, at the entrance and on the plaza sign of a **SOCAR-inspired representative office**. The model is not a replica of a real SOCAR building and is not an officially deployed SOCAR system.
- The Wattson AI logo comes from `public/brand/wattson-logo.png` (the project's own asset).

## Generated in code (no external asset)

- Lighting environment: three.js `RoomEnvironment` (procedural, MIT).
- Office screen images, the lobby display, floor directory and signs: drawn on canvases at runtime.
- Furniture, plants, lifts, plant equipment, the canopy and cars: procedural geometry with the PBR materials above.
- Campus (`scene/Site.tsx`, `scene/siteLayout.ts`): the lawn texture is canvas noise. Trees, shrubs and hedges are deformed icosahedra with a wind-sway shader. The reflecting pool, flagpoles, flags, benches, planters, parking, bicycle racks and street lights are procedural.
- Lift mirror: three.js `Reflector` (MIT). It is rendered in real time, only near the lift cab, and not at low quality.
- Blinds (slat texture), light switches, electrical panels and the BMS video wall: canvas textures and procedural geometry. The video wall shows SIMULATED values only.
