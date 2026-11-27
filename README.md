# RL Physics Lab — Exact 120Hz Rocket League Free Play (WebAssembly)

A playable browser Free Play simulator mirroring **Rocket League's exact physics** down to Bullet 3 rigid-body precision.

Rather than approximating vehicle handling or ball bounces in JavaScript, this app compiles **RocketSim v2.2.1 + Rocket League-patched Bullet Physics 3.24** directly to **WebAssembly** (`public/rocketsim.wasm`, 561 KB, >50,000 ticks/sec) paired with a clean-room parametric **DFH Stadium (Soccar)** BVH triangle mesh and a Three.js visualizer.

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fogdaastra%2Fcar-soccer)

---

## Verified Rocket League Physics Implementation

Every constant and mechanic is verified against RocketSim, RLBot Wiki, and Sam Mish's RLUtilities research:

| System | Exact Behavior Implemented in 120Hz Bullet 3.24 WASM |
| --- | --- |
| **Tick Rate & Units** | Fixed `120 Hz` (`dt = 1/120 s`), Unreal Units (`1 UU = 1 cm`), Bullet internal scale `1/50`, gravity `-650 UU/s²`. |
| **Bullet 2.7x Patches** | Psyonix ball-wall contact normal averaging (`m_isSpecial`), `erp2 = 0.8`, `splitImpulsePenetrationThreshold = 1e30`, `+0.08 BT` sphere margin, `btInternalEdgeUtility` seam smoothing, low-velocity restitution fix. |
| **Vehicle Suspension** | Modified `btRaycastVehicle` (`btVehicleRL`) with 4 raycast wheels, stiffness `500`, compression damping `25`, relaxation damping `40`, max travel `12 UU`, front/rear force scales (`35.75` / `54.265`), bottom-out pushback impulse, and exact lateral/longitudinal friction curves. |
| **Throttle, Steer & Drift** | Mass `180`, throttle torque curve (`1.0 @ 0 → 0.1 @ 1400 → 0.0 @ 1410 UU/s`), brake `-3500 UU/s²`, coasting brake `0.15×`, speed-dependent steer curvature (`0.53356 rad @ 0 → 0.03454 rad @ 3000`), analog powerslide rise `5/s` & fall `2/s`, and wall/ceiling sticky force (`0.5 + 1 - \|up.z\|`). |
| **Boost & Supersonic** | `991.67 UU/s²` ground / `1058.33 UU/s²` air acceleration, `33.33/s` consumption, `0.10 s` min burst, `2300 UU/s` cap, Supersonic trigger `2200 UU/s` maintained down to `2100 UU/s` for `1.0 s`. |
| **Jump, Dodge & Air Control** | Immediate impulse `291.67 UU/s` + hold force `1458.33 UU/s²` up to `0.20 s`, `1.25 s` flip window (infinite flip after ceiling drop or 4-wheel ball flip reset), `500 UU/s` directional dodge + speed scaling, `0.35` Z-damping (`0.15–0.21 s`), flip-cancel, stall, autoflip, autoroll, air torque `(130, 95, 400)` & damping `(30, 20, 50)`, `5.5 rad/s` cap, and `66.67 UU/s²` air throttle. |
| **Ball & Car-Ball Hits** | Mass `30`, radius `91.25 UU` (rests at `93.15 UU`), restitution `0.60`, friction `0.35`, drag `0.03`, max speed `6000 UU/s`, max spin `6.0 rad/s`, plus Psyonix's directional extra impulse (`z × 0.35`, forward bias `0.65`, relative-speed curve `0.65 → 0.30`). |
| **All 6 Official Hitboxes** | Live switchable **Octane**, **Dominus**, **Plank**, **Breakout**, **Hybrid**, and **Merc** with exact simulation collision extents, center-of-mass offsets, and wheel offsets/radii. |
| **DFH Stadium Arena** | `8192 × 10240 × 2048 UU` watertight parametric mesh shared 1:1 between Bullet BVH and Three.js: `45°` corners (`R = 874.04 UU`), bottom ramps (`256 UU` side/corner, `160 UU` backwall), ceiling ramps (`512 UU`), `1792 × 640 × 880 UU` goals with `96 UU` interior fillets, and all `34` boost pads. |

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
- `R`: Reset Shot · `H`: Exact Hitbox & 4-Wheel Raycast Debug Overlay · `Esc`: Physics Lab & Settings

### Gamepad (Xbox / DualSense / DualShock)
Plug in any standard controller — automatically detected with configurable Rocket League **Cross / Circle deadzone**, **Dodge Deadzone**, **Steering Sensitivity**, and **Aerial Sensitivity**:
- `RT` / `LT`: Throttle / Brake · `Left Stick`: Steer / Pitch & Yaw
- `A (✕)`: Jump / Dodge · `B (○)`: Boost · `X (□)`: Powerslide & Free Air Roll
- `LB (L1)` / `RB (R1)`: Air Roll Left / Right · `Y (△)`: Ball Cam · `Select`: Reset · `D-Pad`: Free Play Ball Controls

---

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

See [THIRD_PARTY_LICENSES.md](./THIRD_PARTY_LICENSES.md) for MIT / zlib notices for RocketSim, Bullet Physics 3.24, and Three.js.
