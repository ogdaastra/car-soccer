#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BUILD_DIR="/tmp/car-soccer-wasm-build"
mkdir -p "$BUILD_DIR" "$ROOT_DIR/public"

RS_FILES=$(find "$ROOT_DIR/physics/rocketsim/src" -name '*.cpp')
BT_FILES=$(find "$ROOT_DIR/physics/rocketsim/libsrc/bullet3-3.24" -name '*.cpp')
APP_FILES="$ROOT_DIR/physics/src/SoccarArenaMesh.cpp $ROOT_DIR/physics/src/HoopsArenaMesh.cpp $ROOT_DIR/physics/src/wasm_bridge.cpp"

ALL_FILES="$RS_FILES $BT_FILES $APP_FILES"

echo "Compiling RocketSim + Bullet 3.24 + SoccarArenaMesh to WebAssembly..."

compile_wasm_obj() {
  local src="$1"
  local rel="${src#$ROOT_DIR/}"
  local obj="$BUILD_DIR/$(echo "$rel" | tr '/' '_').o"
  em++ -std=c++20 -O3 -fno-rtti -fno-exceptions \
    -DRS_DONT_LOG \
    -I"$ROOT_DIR/physics/rocketsim/libsrc/bullet3-3.24" \
    -c "$src" -o "$obj"
}

# Note: RocketSim uses dynamic_cast in Ball::IsSphere() and Arena::~Arena() and exceptions in RS_ERR_CLOSE,
# so we compile WITH standard C++ RTTI/exceptions disabled? No, keep RTTI & exceptions enabled for safety!
compile_wasm_obj_safe() {
  local src="$1"
  local rel="${src#$ROOT_DIR/}"
  local obj="$BUILD_DIR/$(echo "$rel" | tr '/' '_').o"
  em++ -std=c++20 -O3 \
    -DRS_DONT_LOG \
    -I"$ROOT_DIR/physics/rocketsim/libsrc/bullet3-3.24" \
    -c "$src" -o "$obj"
}

export ROOT_DIR BUILD_DIR
export -f compile_wasm_obj_safe

printf '%s\n' $ALL_FILES | xargs -P "$(nproc)" -I{} bash -c 'compile_wasm_obj_safe "$@"' _ {}

echo "Linking public/rocketsim.js + public/rocketsim.wasm..."
em++ -O3 \
  "$BUILD_DIR"/*.o \
  -o "$ROOT_DIR/public/rocketsim.js" \
  -s MODULARIZE=1 \
  -s EXPORT_ES6=1 \
  -s EXPORT_NAME="createRocketSimModule" \
  -s ENVIRONMENT="web,worker" \
  -s INITIAL_MEMORY=33554432 \
  -s ALLOW_MEMORY_GROWTH=1 \
  -s FILESYSTEM=0 \
  -s EXPORTED_RUNTIME_METHODS='["HEAPF32","HEAPU32","HEAPU8"]' \
  -s EXPORTED_FUNCTIONS='["_sim_init","_sim_step","_sim_set_game_mode","_sim_get_game_mode","_sim_reset_dropshot_tiles","_sim_set_controls","_sim_set_sensitivities","_sim_set_air_pitch_safety","_sim_set_infinite_boost","_sim_set_dodge_deadzone","_sim_set_car_body","_sim_reset_kickoff","_sim_clear_goal","_sim_freeplay_action","_sim_get_state_ptr","_sim_get_state_floats","_sim_get_arena_vert_count","_sim_get_arena_verts_ptr","_sim_get_arena_index_count","_sim_get_arena_indices_ptr","_sim_get_arena_tags_ptr","_sim_get_dropshot_arena_vert_count","_sim_get_dropshot_arena_verts_ptr","_sim_get_dropshot_arena_index_count","_sim_get_dropshot_arena_indices_ptr","_sim_get_dropshot_arena_tags_ptr","_sim_get_dropshot_tile_positions_ptr","_sim_get_dropshot_tiles_ptr","_sim_clear_cars","_sim_add_car","_sim_set_local_slot","_sim_set_car_controls","_sim_set_car_config","_sim_set_cars_frozen","_sim_reset_match_kickoff","_sim_get_car_count","_sim_get_multi_car_ptr","_sim_get_multi_car_stride","_sim_get_last_touch_slot","_sim_set_ball_state","_sim_set_car_state","_sim_set_car_always_demo"]'

ls -lh "$ROOT_DIR/public/rocketsim.js" "$ROOT_DIR/public/rocketsim.wasm"
echo "WASM build complete!"
