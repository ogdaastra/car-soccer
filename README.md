# Nitrokick

Nitrokick is arcade car football that runs in the browser: drive, boost and fly rocket cars to hit a giant ball into the net, against bots, in training packs or online with friends. Under the hood it runs a 120 Hz rigid-body physics engine compiled to WebAssembly, rendered with Three.js.

Rather than approximating vehicle handling or ball bounces in JavaScript, this app compiles **RocketSim + RocketSim PR #86 (real-game replay parity) + RocketGPU bit-exact constants + RL-patched Bullet Physics 3.24** directly to **WebAssembly** (`public/rocketsim.wasm`, 590 KB, >37,000 ticks/sec — 300× real-time) with a clean-room parametric **DFH Stadium (Soccar)** BVH triangle mesh.

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fogdaastra%2Fcar-soccer)

---

## Verified Replay-Parity Rocket League Physics (34 / 34 Native Checks Passing)

Cross-verified against real Rocket League match recordings via **RocketSim PR #86** (MIT), **RocketGPU** (MIT), RLBot Wiki, and Sam Mish's RLUtilities research:

| System | Exact Behavior Implemented in 120Hz Bullet 3.24 WASM |
| --- | --- |
| **Tick Rate, Rounding & Input** | Fixed `120 Hz` (`dt = 1/120 s`), Unreal Units (`1 UU = 1 cm`), Bullet scale `1/50`, gravity `-650 UU/s²`. Tick-start state rounding (`0.01 UU` pos/vel, `0.0001 rad/s` angVel), tick-start `2300 UU/s` / `5.5 rad/s` velocity clamping, and exact **8-bit UE3 axis quantization** (`-/128`, `+/127`). |
| **Bullet 2.82 / Psyonix Patches** | Persistent non-warmstarted contact manifolds (ball-arena, ball-car, car-plane, car-car), Bullet 2.82 depth-first `btQuantizedBvh` traversal, backface triangle culling (`SphereTriangleDetector`), front-face car-triangle normals (`btGjkPairDetector`), clamped `btInternalEdgeUtility` seam smoothing, normalized special ball-wall averaging, zero rest-velocity threshold vs arena, `erp2 = 0.8`. |
| **Vehicle Suspension & Wheels** | Modified `btVehicleRL` with wheelbase-derived front/rear `suspensionForceScale`, `14.5 UU` unclamped suspension travel, `1/60 s` pushback solver ERP, raw unprojected wheel-axle lateral friction against a fixed body, post-suspension friction solving, minimum hardpoint hit distance (`hitbox.z/2 - 2.25 UU`), and exact analytical **`RaySphere`** / **`RayCarBox`** wheel rays for crisp ball flip resets & wheel-ball pushback. |
| **Per-Body Ackermann Steering** | Exact wheelbase `L` and front track `T` Ackermann-adjusted steer & powerslide angle curves for all 6 hitboxes (Octane `30.57°`, Dominus `29.92°`, Plank `30.34°`, Breakout `30.56°`, Hybrid `30.58°`, Merc `30.57°` at `0 UU/s`), analog powerslide rise `5/s` & fall `2/s`, throttle deadzone `0.01`, and last-tick world-normal sticky forces. |
| **Boost & Supersonic** | `991.67 UU/s²` thrust (air boost auto-engages full `66.67 UU/s²` air throttle = `1058.33 UU/s²` without double-counting `W`), first boost tick free, `33.3/s` consumption, `0.10 s` min burst, Supersonic at `2200 UU/s` with `1.0 s` grace down to `2100 UU/s` + smooth `+5°` supersonic FOV kick. |
| **Jump, Dodge & Air Control** | Immediate impulse `291.67 UU/s` + hold force `1458.33 UU/s²` (`0.0249–0.20 s`, release latches hold off), `0.125 s` ground `bJumped` reset, `1.25 s` flip window (infinite flip after ceiling drop or 4-wheel ball flip reset), **trigger-tick dodge torque**, `rintf` dodge torque `(260, 224)` & backward impulse rounding, **aerial damping active during dodges**, early **flip-cancel from `0.041 s`**, prepass `0.35` Z-damp (`0.15–0.21 s`), `0.30 s` post-flip pitch-lock, stall, autoflip (`dot(up, n) < -0.966`), and autoroll. |
| **Ball & Car-Ball Hits** | Mass `30.000002`, radius `91.24999 UU` (rests at `93.15 UU`, never sleeps), restitution `0.60`, friction `0.35`, drag `0.03`, max `6000 UU/s` & `6.0 rad/s`, plus Psyonix directional extra impulse evaluated on **start-of-tick** relative velocities. |
| **All 6 Official Hitboxes** | Full-precision **Octane**, **Dominus**, **Plank**, **Breakout**, **Hybrid**, and **Merc** with exact published `+2.5 UU` skin box extents, implicit box margins, center-of-mass offsets, and wheel geometry. |
| **DFH Stadium & Boost Pads** | `8192 × 10240 × 2048 UU` watertight parametric mesh shared 1:1 between Bullet BVH and Three.js: `45°` corners (`R = 874.04 UU`), bottom ramps (`256/160 UU`), ceiling ramps (`512 UU`), exact `892.755 × 642.775 × 880 UU` goal mouths (`5215.49 UU` score line), and all `34` boost pads with exact pickup cylinders (`160/128 + 48 UU`) & `481/1201` tick respawns. |

## Graphics, Performance & Game Feel
- **Dusk DFH Stadium (Low Draw-Call Pipeline)**: Merged static stadium architecture, instanced boost pads, scoped PMREM floodlight reflections (Car & Ball only), golden-dusk sky dome with early-Z culling, towering floodlight pylons, tiered grandstands, distortion-free hexagonal dome glass, circular-filleted team trim bands, mowed turf, and woven diamond goal nets (`~50` draw calls total).
- **Sculpted 3D Cars & Clearcoat Paint**: Distinct multi-part beveled 3D silhouettes for all 6 hitboxes aligned 1:1 to their exact Bullet hitboxes, 5 selectable metallic paint finishes, merged 5-spoke rims with live suspension arms, headlights, dynamic brake taillights, and grounded contact shadows.
- **High-FPS Quality Modes & Adaptive Scaling**: Choose between **Fast (Max FPS)**, **Balanced**, and **High + Shadows** in Settings (`Esc`), plus automatic software-WebGL detection and dynamic resolution scaling so gameplay stays responsive even on integrated laptop GPUs.
- **Pooled VFX & Web Audio**: Zero-GC pooled boost plasma plumes, dual supersonic rear-wheel ribbons, exact-contact car-ball shockwaves & sparks, fast-ball motion ribbon, powerslide tire smoke, body wall-scrape sparks, team-colored goal explosions, and synthesized Web Audio cues.

---

## Controls

### Keyboard & Mouse (Works with Mouse OR Keyboard-Only)
- `W` / `S`: Throttle / Reverse (Ground) · Pitch Down / Up (Air)
- `A` / `D`: Steer Left / Right (Ground) · Yaw Left / Right (Air)
- `Q` / `E`: Directional Air Roll Left / Right
- `Left Shift`: Powerslide (Ground) & Free Air Roll modifier (Air)
- `Space` / `K` / `Right Click`: Jump / Double Jump / Dodge
- `J` / `Right Shift` / `Left Click`: Boost
- `F` / `C` / `Tab`: Toggle Ball Cam / Car Cam · Hold `V`: Rear View
- `1`–`7`: Free Play Ball Controls (`1` Dribble, `2` Pass, `3` Pop, `4` Defend Shot, `5` Wall-to-Air Setup, `6` Aerial Pass, `7` Possession)
- `R`: Reset Shot (retries the current shot in training) · `H`: Exact Hitbox & 4-Wheel Raycast Debug Overlay · `Esc`: Settings
- `G`: Garage (boost trails, goal explosions, decals, paint finishes, wheels, toppers, engine audio, goal horns) · `P`: Play menu (matches vs bots, training packs)

### Gamepad (Xbox / DualSense / DualShock)
Plug in any standard controller — automatically detected with configurable Rocket League **Cross / Circle deadzone**, **Dodge Deadzone**, **Steering Sensitivity**, and **Aerial Sensitivity**:
- `RT` / `LT`: Throttle / Brake · `Left Stick`: Steer / Pitch & Yaw
- `A (✕)`: Jump / Dodge · `B (○)`: Boost · `X (□)`: Powerslide & Free Air Roll
- `LB (L1)` / `RB (R1)`: Air Roll Left / Right · `Y (△)`: Ball Cam · `Select`: Reset · `D-Pad`: Free Play Ball Controls

### Touch (phones & tablets)
On-screen controls appear automatically when you play with touch, and hide again when you use a keyboard or controller.
- **Left half of the screen**: a floating stick appears under your thumb. Hold it to drive, slide left/right to steer, pull down to brake and reverse. In the air it pitches and turns the car, and jumping with it pushed flips that way.
- **Right side**: Jump (big button), Boost (its ring is your boost meter), Drift (Air roll while airborne) and Ball cam. Slide your thumb from Boost onto Jump without lifting.
- Tap the score at the top during a match for the full scoreboard. Settings → Controls → Touch controls has Auto / Always on / Off, the driving style (hold to drive, or push up to drive) and button size.

---

## Garage, Bots & Training
- **Garage (`G`)**: 8 cosmetic slots with original designs: boost trails (each has its own flame colours and particles), goal explosions, decals projected onto any body, paint finishes (clear coat, matte, satin, pearlescent, chrome, carbon, colour shift, neon edge), rim styles, toppers/antennas, synthesized engine voices and goal horns. Your loadout is saved on your device and shared with other players in online rooms.
- **Levels and Nitro crates**: every win gives XP (more on harder bots, online and against the boss, plus a little per goal), and every level gives a crate. Level 1 and every 5th level give a Nitro Bottle (2 parts), every 10th a Nitro Tank (3 parts), every 50th the **Nitro Vault** mega drop (one guaranteed Pro part, then a 50% chance of a second Pro, 20% of a Concept and 5% of a Contraband), and the rest a Nitro Can (1 part). Crates only drop parts you don't own yet. Everyone starts with one basic item in each slot and earns the rest. The Garage lists every slot from most common to rarest.
  - **Car bodies**: Octane, Plank, Breakout, Hybrid and Merc are free. **Dominus** and **Fennec** are Contraband drops from crates. Pick your body in the Garage's Body slot or in Settings.
  - Rarities, from common to rarest: **Stock**, **Primer**, **Chop Shop**, **Rally**, **Pro**, **Concept**, **Contraband**. Beta rewards stay a separate tier for the early testers. The rarity of every item, the crate odds and the XP rules live in one file, `api/src/rewards.json`, which the server and the game both read.
  - Signed-in players' progress is stored on the server (`GET /api/progress`, `POST /api/progress/win`, `POST /api/progress/open`), and the server rolls every crate. Guests and mirrors without the API keep progress on the device. A counted win needs a few minutes since the last one, up to 30 a day.
- **Photo mode (`O`)**: fly a free camera anywhere in the arena in free play. Drag to look, `WASD` to fly, `E`/`Q` up and down, `Shift` fast, `Alt` slow, mouse wheel to zoom. **Noclip** (`N`) lets the camera pass through walls, the floor and the ceiling; with it off the camera stays inside the arena. **Freeze time** (`T`) stops the world, **Hide UI** (`H`) clears the screen, and **Take photo** (`Enter`) saves a PNG. On touch, one finger looks and two fingers move; on a controller, the sticks fly and the triggers go up and down.
- **Replay free camera**: in the Replay theater, cycle the camera (Director → Ball → Car → Free) to fly around the replay with the same controls, with a Noclip button.
- **Matches vs bots (`P`)**: 1v1 to 4v4 in any mode, on any map (Stadium, Night, Neon City, Winter), at Rookie, Pro or All-Star skill.
- **Online rooms**: pick the mode, map and team size when you create a room. The player who made the room gets **host controls** in the Online panel, which work in the lobby and mid-match: change the mode, map, team size and match length (3, 5, 10 minutes or no limit), add or take away goals for either team, move players between teams, kick players, add or remove bots (not on the dedicated server), and reset the kickoff. These run on the normal match host (countdown, goal replays, overtime, end screen with MVP and stats) with networking switched off.
- **Training packs (`P`)**: Striker, Goalie and Aerial packs with a timer, success detection and a score at the end.
- **Accounts**: on the Azure site, sign in with GitHub or Microsoft (Azure Static Web Apps built-in auth, no backend needed). Players who sign in before the beta ends (`BETA_ENDS_AT` in `src/account/beta.ts`), or who are listed in `BETA_TESTERS`, unlock the beta-only **Founder's Mark** decal and **Prototype** boost.
- **Neon City theme**: an original night-time skyline of neon towers and billboards around the stadium (cycle Day → Night → Neon with the theme button).

## Development & Building

```bash
npm install
npm run dev      # Start local Vite dev server
npm run build    # Type-check + build production dist/ (ready for Vercel)
```

To recompile the WebAssembly physics binary (requires Emscripten `em++`):

```bash
npm run build:wasm
```

## Licenses

See [THIRD_PARTY_LICENSES.md](./THIRD_PARTY_LICENSES.md) for MIT / zlib notices for RocketSim, RocketGPU, Bullet Physics 3.24, and Three.js.

## Bug reports

The menu has **Report a bug**. Reports go to `POST /api/bugs` (anyone, 5 per sender every 10 minutes) and are kept in `bugs.json` in the `STORAGE_URL` container (memory only without it). The admin reads, marks fixed and removes them under **Bug reports** in the admin panel (`/api/manage/bugs`).

Goal horn uploads are open to every signed-in player who isn't banned; an admin can still turn them off for one player.
