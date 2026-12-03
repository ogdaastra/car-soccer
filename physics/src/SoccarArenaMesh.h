#pragma once

#include <cstdint>
#include <vector>

namespace CarSoccer {

struct ArenaMeshData {
    // Vertices in Unreal Units (X, Y, Z interleaved: 3 floats per vertex)
    std::vector<float> verticesUU;
    // Triangle indices (3 uint32 per triangle, CCW inward-facing normals)
    std::vector<uint32_t> indices;
    // Surface tag per triangle:
    // 0 = floor/pitch, 1 = upper wall/top ramp, 2 = ceiling, 3 = blue goal, 4 = orange goal,
    // 5 = opaque lower wall-pitch cove lip / Dropshot apron & center divider
    std::vector<uint8_t> surfaceTags;
};

// Generates the clean-room, watertight DFH Stadium / Soccar collision & visual mesh
// matching Rocket League's exact standard Soccar dimensions:
//   Side walls: x = +/-4096 UU, bottom ramp R = 256 UU, top ramp R = 512 UU
//   Back walls: y = +/-5120 UU, bottom ramp R = 160 UU, top ramp R = 512 UU
//   45-deg corners: |x| + |y| = 8064 UU, horizontal fillet R = 256*(2+sqrt(2)) ~= 874.04 UU
//   Ceiling: z = 2048 UU
//   Goals: half-width 896 UU, height 640 UU, depth 880 UU, interior fillets R = 96 UU
ArenaMeshData BuildSoccarArenaMesh();

// Generates the clean-room, watertight Core 707 Dropshot hexagonal arena collision & visual mesh
// matching RocketSim's 140 breakable hex tiles (70/team) and ARENA_HEIGHT_DROPSHOT (2024 UU).
ArenaMeshData BuildDropshotArenaMesh();

// Serializes the arena mesh (collision surfaces only, in Bullet Units = UU / 50)
// into RocketSim's CollisionMeshFile (.cmf) binary buffer format for RocketSim::InitFromMem().
std::vector<uint8_t> BuildSoccarCMFBuffer(const ArenaMeshData& meshData);

// Serializes the Dropshot arena mesh (hex walls, curved ramps, outer floor apron, center divider;
// excludes ceiling handled by btStaticPlaneShape and omits tile interiors so ball falls through broken tiles).
std::vector<uint8_t> BuildDropshotCMFBuffer(const ArenaMeshData& meshData);

// Hoops court collision (original geometry): perimeter ramps + one net/rim mesh per hoop.
// Each net mesh has exactly 505 vertices, which RocketSim uses to give it the HOOPS_NET mask
// (the ball collides with it, cars drive through it). Floor, ceiling and walls are planes.
std::vector<std::vector<uint8_t>> BuildHoopsCMFBuffers();

} // namespace CarSoccer
