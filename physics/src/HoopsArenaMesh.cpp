// Original Hoops court collision geometry for RocketSim (GameMode::HOOPS).
//
// RocketSim already adds the floor, ceiling and the four flat walls as planes for Hoops, so this
// file only provides:
//   1. curved bottom ramps where the floor meets each wall (so cars can drive up the walls), and
//   2. one elliptical "net" per hoop: a ring-topped wall around the scoring zone. RocketSim scores a
//      Hoops goal when the ball drops below z = 270 inside the ellipse
//          x^2 + (|y| * 0.9 - 2770)^2 < 716^2
//      The net stops the ball rolling in along the floor, so it has to come in over the rim.
//      Each net mesh has exactly 505 vertices: RocketSim detects that count and gives the mesh the
//      HOOPS_NET collision mask (the ball hits it, cars drive straight through it).

#include "SoccarArenaMesh.h"

#include <cmath>
#include <cstring>
#include <vector>

namespace CarSoccer {
namespace {

constexpr float UU_TO_BT = 1.0f / 50.0f;
constexpr float EXTENT_X = 8900.0f / 3.0f;
constexpr float EXTENT_Y = 3581.0f;
constexpr float RAMP_R = 256.0f;
constexpr float PI_F = 3.14159265358979f;

struct Mesh {
    std::vector<float> v;      // UU
    std::vector<int32_t> idx;
    int32_t add(float x, float y, float z) {
        v.push_back(x);
        v.push_back(y);
        v.push_back(z);
        return static_cast<int32_t>(v.size() / 3 - 1);
    }
    void tri(int32_t a, int32_t b, int32_t c) {
        idx.push_back(a);
        idx.push_back(b);
        idx.push_back(c);
    }
};

std::vector<uint8_t> ToCMF(const Mesh& m) {
    const int32_t numTris = static_cast<int32_t>(m.idx.size() / 3);
    const int32_t numVerts = static_cast<int32_t>(m.v.size() / 3);
    std::vector<uint8_t> buf(sizeof(int32_t) * (2 + m.idx.size()) + sizeof(float) * m.v.size());
    uint8_t* p = buf.data();
    std::memcpy(p, &numTris, 4);
    p += 4;
    std::memcpy(p, &numVerts, 4);
    p += 4;
    std::memcpy(p, m.idx.data(), sizeof(int32_t) * m.idx.size());
    p += sizeof(int32_t) * m.idx.size();
    for (float f : m.v) {
        float bt = f * UU_TO_BT;
        std::memcpy(p, &bt, 4);
        p += 4;
    }
    return buf;
}

// Quarter-circle ramp along one wall. (ax, ay) runs along the wall, n is the inward normal.
void AddRamp(Mesh& m, float wallX, float wallY, float nx, float ny, float tx, float ty, float halfLen) {
    const int seg = 8;
    const int base = static_cast<int>(m.v.size() / 3);
    for (int s = 0; s <= seg; ++s) {
        const float a = (PI_F * 0.5f) * (static_cast<float>(s) / seg); // 0: floor edge, 90deg: wall
        // centre of the arc sits R in from the wall and R up from the floor
        const float inward = RAMP_R - std::sin(a) * RAMP_R;
        const float z = RAMP_R - std::cos(a) * RAMP_R;
        for (int e = 0; e < 2; ++e) {
            const float t = e == 0 ? -halfLen : halfLen;
            m.add(wallX + nx * inward + tx * t, wallY + ny * inward + ty * t, z);
        }
    }
    for (int s = 0; s < seg; ++s) {
        const int a = base + s * 2;
        // winding so the normal faces into the arena
        m.tri(a, a + 1, a + 3);
        m.tri(a, a + 3, a + 2);
    }
}

Mesh BuildNet(float signY) {
    Mesh m;
    const int around = 101;
    const int rows = 5; // 101 * 5 = 505 vertices exactly
    const float rimZ = 400.0f;
    const float cy = 2770.0f / 0.9f;     // ellipse centre |y|
    const float rx = 716.0f;
    const float ry = 716.0f / 0.9f;
    for (int r = 0; r < rows; ++r) {
        const float z = rimZ * static_cast<float>(r) / (rows - 1);
        // slight inward lean toward the top so the rim reads as a lip
        const float shrink = 1.0f - 0.04f * static_cast<float>(r) / (rows - 1);
        for (int i = 0; i < around; ++i) {
            const float a = 2.0f * PI_F * static_cast<float>(i) / around;
            float x = std::cos(a) * rx * shrink;
            float y = cy + std::sin(a) * ry * shrink;
            if (y > EXTENT_Y - 2.0f) y = EXTENT_Y - 2.0f; // flatten against the back wall
            m.add(x, signY * y, z);
        }
    }
    for (int r = 0; r < rows - 1; ++r) {
        for (int i = 0; i < around; ++i) {
            const int a = r * around + i;
            const int b = r * around + (i + 1) % around;
            const int c = a + around;
            const int d = b + around;
            // outward-facing (away from the hoop centre) so a ball arriving from the field bounces off
            // (mirroring y for the blue hoop flips handedness, so the winding swaps too)
            if (signY > 0) {
                m.tri(a, b, c);
                m.tri(b, d, c);
            } else {
                m.tri(a, c, b);
                m.tri(b, c, d);
            }
        }
    }
    return m;
}

} // namespace

std::vector<std::vector<uint8_t>> BuildHoopsCMFBuffers() {
    std::vector<std::vector<uint8_t>> out;
    Mesh ramps;
    AddRamp(ramps, -EXTENT_X, 0, 1, 0, 0, 1, EXTENT_Y - RAMP_R);
    AddRamp(ramps, EXTENT_X, 0, -1, 0, 0, -1, EXTENT_Y - RAMP_R);
    AddRamp(ramps, 0, -EXTENT_Y, 0, 1, -1, 0, EXTENT_X - RAMP_R);
    AddRamp(ramps, 0, EXTENT_Y, 0, -1, 1, 0, EXTENT_X - RAMP_R);
    out.push_back(ToCMF(ramps));
    out.push_back(ToCMF(BuildNet(-1.0f)));
    out.push_back(ToCMF(BuildNet(1.0f)));
    return out;
}

} // namespace CarSoccer
