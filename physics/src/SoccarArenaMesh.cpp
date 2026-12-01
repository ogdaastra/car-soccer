#include "SoccarArenaMesh.h"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <unordered_map>

namespace CarSoccer {

namespace {

constexpr float PI = 3.14159265358979323846f;
constexpr float UU_TO_BT = 1.0f / 50.0f;

// Standard Rocket League Soccar (DFH Stadium) exact dimensions in Unreal Units
constexpr float EXT_X = 4096.0f;
constexpr float EXT_Y = 5120.0f;
constexpr float HEIGHT = 2048.0f;
constexpr float R_TOP = 512.0f;
constexpr float R_BOT_SIDE = 256.0f;
constexpr float R_BOT_BACK = 160.0f;

// 45-degree corner plane |x| + |y| = 8064, with exact circular horizontal fillet
// Tangent on back wall at x = 2944 - T_H, meeting 45-deg wall at (3200, -4864)
// Tangent on side wall at y = -3968 + T_H, meeting 45-deg wall at (3840, -4224)
constexpr float SQRT2 = 1.4142135623730950488f;
constexpr float R_HORIZ = 256.0f * (2.0f + SQRT2); // 874.03875 UU
constexpr float T_HORIZ = 256.0f * SQRT2;          // 362.03875 UU (= R_HORIZ * tan(pi/8))

constexpr float CORNER_BACK_X = 2944.0f;  // Intersection of y=-5120 and x-y=8064
constexpr float CORNER_SIDE_Y = -3968.0f; // Intersection of x=4096 and x-y=8064

constexpr float GOAL_HALF_W = 892.755f;
constexpr float GOAL_H = 642.775f;
constexpr float GOAL_DEPTH = 880.0f;
constexpr float GOAL_CORNER_R = 96.0f;
constexpr float GOAL_BACK_R = 200.0f;
constexpr float GOAL_LIP_R = 16.0f;
constexpr float GOAL_RAMP_BLEND_X = 1152.0f; // Where back wall bottom ramp reaches full R=160

struct V3 {
    float x, y, z;
    V3 operator+(const V3& o) const { return {x + o.x, y + o.y, z + o.z}; }
    V3 operator-(const V3& o) const { return {x - o.x, y - o.y, z - o.z}; }
    V3 operator*(float s) const { return {x * s, y * s, z * s}; }
};

inline V3 Cross(const V3& a, const V3& b) {
    return {a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x};
}

inline float Dot(const V3& a, const V3& b) {
    return a.x * b.x + a.y * b.y + a.z * b.z;
}

inline float Smoothstep(float t) {
    t = std::clamp(t, 0.0f, 1.0f);
    return t * t * (3.0f - 2.0f * t);
}

// Quantized vertex weld key (0.01 UU resolution) so shared edges stay watertight
struct WeldKey {
    int64_t x, y, z;
    bool operator==(const WeldKey& o) const { return x == o.x && y == o.y && z == o.z; }
};

struct WeldKeyHash {
    size_t operator()(const WeldKey& k) const {
        size_t h = std::hash<int64_t>{}(k.x);
        h ^= std::hash<int64_t>{}(k.y) + 0x9e3779b97f4a7c15ULL + (h << 6) + (h >> 2);
        h ^= std::hash<int64_t>{}(k.z) + 0x9e3779b97f4a7c15ULL + (h << 6) + (h >> 2);
        return h;
    }
};

class MeshBuilder {
public:
    ArenaMeshData out;
    std::unordered_map<WeldKey, uint32_t, WeldKeyHash> weldMap;

    uint32_t AddVertex(const V3& p) {
        WeldKey key{
            static_cast<int64_t>(std::llround(p.x * 100.0f)),
            static_cast<int64_t>(std::llround(p.y * 100.0f)),
            static_cast<int64_t>(std::llround(p.z * 100.0f)),
        };
        auto it = weldMap.find(key);
        if (it != weldMap.end()) return it->second;
        uint32_t idx = static_cast<uint32_t>(out.verticesUU.size() / 3);
        out.verticesUU.push_back(p.x);
        out.verticesUU.push_back(p.y);
        out.verticesUU.push_back(p.z);
        weldMap.emplace(key, idx);
        return idx;
    }

    // Adds triangle oriented so its normal aligns with expectedNormal
    void AddTri(const V3& a, const V3& b, const V3& c, const V3& expectedNormal, uint8_t tag) {
        V3 n = Cross(b - a, c - a);
        float len2 = Dot(n, n);
        if (len2 < 1e-4f) return; // Skip degenerate triangle

        uint32_t ia = AddVertex(a);
        uint32_t ib = AddVertex(b);
        uint32_t ic = AddVertex(c);
        if (ia == ib || ib == ic || ic == ia) return;

        if (Dot(n, expectedNormal) >= 0.0f) {
            out.indices.push_back(ia);
            out.indices.push_back(ib);
            out.indices.push_back(ic);
        } else {
            out.indices.push_back(ia);
            out.indices.push_back(ic);
            out.indices.push_back(ib);
        }
        out.surfaceTags.push_back(tag);
    }

    void AddQuad(const V3& a, const V3& b, const V3& c, const V3& d, const V3& expectedNormal, uint8_t tag) {
        AddTri(a, b, c, expectedNormal, tag);
        AddTri(a, c, d, expectedNormal, tag);
    }
};

struct Station {
    float x, y;     // Point on vertical wall mid-section
    float nx, ny;   // Inward horizontal unit normal
    float rBot;     // Bottom ramp radius at this station
    bool inGoalSpan; // True for |x| < GOAL_HALF_W on back walls
};

// Build one half-perimeter from Blue backwall x=0 -> Right side wall -> Orange backwall x=0 (CCW)
// Then mirror to full 360-degree CCW loop.
std::vector<Station> BuildPerimeterStations() {
    // First construct one quadrant from Blue goal edge x=0, y=-5120 -> Right center x=4096, y=0
    std::vector<Station> q;

    const float backArcStartX = CORNER_BACK_X - T_HORIZ; // ~2581.96
    const float sideArcEndY = CORNER_SIDE_Y + T_HORIZ;   // ~-3605.96

    // 1. Inside goal opening span: x = 0 to GOAL_HALF_W (just for upper wall/ceiling ramp continuity)
    // We sample stations along x = [0, 448, 800, 896]
    const float goalXs[] = {0.0f, 448.0f, 800.0f, GOAL_HALF_W};
    for (float x : goalXs) {
        q.push_back({x, -EXT_Y, 0.0f, 1.0f, 0.0f, x < GOAL_HALF_W - 0.5f});
    }

    // 2. Back wall ramp blend from x = GOAL_HALF_W (896) to GOAL_RAMP_BLEND_X (1152)
    constexpr int BLEND_STEPS = 4;
    for (int i = 1; i <= BLEND_STEPS; ++i) {
        float t = static_cast<float>(i) / BLEND_STEPS;
        float x = GOAL_HALF_W + (GOAL_RAMP_BLEND_X - GOAL_HALF_W) * t;
        float rBot = R_BOT_BACK * Smoothstep(t);
        q.push_back({x, -EXT_Y, 0.0f, 1.0f, rBot, false});
    }

    // 3. Flat back wall from GOAL_RAMP_BLEND_X (1152) to backArcStartX (~2581.96)
    constexpr int BACK_FLAT_STEPS = 4;
    for (int i = 1; i <= BACK_FLAT_STEPS; ++i) {
        float t = static_cast<float>(i) / BACK_FLAT_STEPS;
        float x = GOAL_RAMP_BLEND_X + (backArcStartX - GOAL_RAMP_BLEND_X) * t;
        q.push_back({x, -EXT_Y, 0.0f, 1.0f, R_BOT_BACK, false});
    }

    // 4. Horizontal corner fillet 1 (back wall -> 45-deg corner), 8 segments
    // Center at (backArcStartX, -EXT_Y + R_HORIZ), angle from -pi/2 to -pi/4
    const float c1x = backArcStartX;
    const float c1y = -EXT_Y + R_HORIZ;
    constexpr int ARC_STEPS = 8;
    for (int i = 1; i <= ARC_STEPS; ++i) {
        float t = static_cast<float>(i) / ARC_STEPS;
        float ang = -0.5f * PI + 0.25f * PI * t;
        float cx = std::cos(ang);
        float sy = std::sin(ang);
        float px = c1x + R_HORIZ * cx;
        float py = c1y + R_HORIZ * sy;
        // Inward normal points toward arc center
        float nx = -cx;
        float ny = -sy;
        float rBot = R_BOT_BACK + (R_BOT_SIDE - R_BOT_BACK) * Smoothstep(t);
        q.push_back({px, py, nx, ny, rBot, false});
    }

    // 5. Flat 45-degree corner wall from (3200, -4864) to (3840, -4224)
    constexpr int CORNER_FLAT_STEPS = 4;
    for (int i = 1; i <= CORNER_FLAT_STEPS; ++i) {
        float t = static_cast<float>(i) / CORNER_FLAT_STEPS;
        float px = 3200.0f + (3840.0f - 3200.0f) * t;
        float py = -4864.0f + (-4224.0f - (-4864.0f)) * t;
        q.push_back({px, py, -1.0f / SQRT2, 1.0f / SQRT2, R_BOT_SIDE, false});
    }

    // 6. Horizontal corner fillet 2 (45-deg corner -> side wall), 8 segments
    // Center at (EXT_X - R_HORIZ, sideArcEndY), angle from -pi/4 to 0
    const float c2x = EXT_X - R_HORIZ;
    const float c2y = sideArcEndY;
    for (int i = 1; i <= ARC_STEPS; ++i) {
        float t = static_cast<float>(i) / ARC_STEPS;
        float ang = -0.25f * PI + 0.25f * PI * t;
        float cx = std::cos(ang);
        float sy = std::sin(ang);
        float px = c2x + R_HORIZ * cx;
        float py = c2y + R_HORIZ * sy;
        q.push_back({px, py, -cx, -sy, R_BOT_SIDE, false});
    }

    // 7. Side wall from y = sideArcEndY to y = 0
    constexpr int SIDE_STEPS = 8;
    for (int i = 1; i <= SIDE_STEPS; ++i) {
        float t = static_cast<float>(i) / SIDE_STEPS;
        float py = sideArcEndY * (1.0f - t);
        q.push_back({EXT_X, py, -1.0f, 0.0f, R_BOT_SIDE, false});
    }

    // Now stitch all 4 quadrants into a full CCW loop:
    // Q1: (+x, +y) as built: (0,-5120) -> (4096, 0)
    // Q2: (+x, -y) reversed: (4096, 0) -> (0, +5120)
    // Q3: (-x, -y) forward:  (0, +5120) -> (-4096, 0)
    // Q4: (-x, +y) reversed: (-4096, 0) -> (0, -5120)
    std::vector<Station> full;
    full.reserve(q.size() * 4);

    // Q1 (0 .. end)
    for (size_t i = 0; i < q.size(); ++i) {
        full.push_back(q[i]);
    }
    // Q2 (end-1 .. 0, mirror Y)
    for (size_t i = q.size() - 1; i-- > 0;) {
        Station s = q[i];
        s.y = -s.y;
        s.ny = -s.ny;
        full.push_back(s);
    }
    // Q3 (1 .. end, mirror X & Y)
    for (size_t i = 1; i < q.size(); ++i) {
        Station s = q[i];
        s.x = -s.x;
        s.y = -s.y;
        s.nx = -s.nx;
        s.ny = -s.ny;
        full.push_back(s);
    }
    // Q4 (end-1 .. 1, mirror X)
    for (size_t i = q.size() - 1; i-- > 1;) {
        Station s = q[i];
        s.x = -s.x;
        s.nx = -s.nx;
        full.push_back(s);
    }

    return full;
}

// Compute vertical profile point at a given perimeter station
// Layout of rings:
//   [0 .. BOT_SEGS]: bottom ramp from floor (z=0) up to z=rBot
//   [BOT_SEGS + 1]:  mid-wall break at z = GOAL_H (640) — matches goal crossbar exactly!
//   [BOT_SEGS + 2 .. BOT_SEGS + 2 + TOP_SEGS]: top ramp from z=1536 up to ceiling z=2048
constexpr int BOT_SEGS = 8;
constexpr int TOP_SEGS = 8;

std::vector<V3> EvalVerticalProfile(const Station& s) {
    std::vector<V3> pts;
    pts.reserve(BOT_SEGS + 1 + 1 + TOP_SEGS + 1);

    // Bottom ramp: center is at (s.x + s.nx * rBot, s.y + s.ny * rBot, rBot)
    // angle alpha from 0 (floor) to pi/2 (wall)
    for (int i = 0; i <= BOT_SEGS; ++i) {
        float a = 0.5f * PI * (static_cast<float>(i) / BOT_SEGS);
        float d = s.rBot * (1.0f - std::sin(a)); // distance inward from wall
        float z = s.rBot * (1.0f - std::cos(a));
        pts.push_back({s.x + s.nx * d, s.y + s.ny * d, z});
    }

    // Wall seam at goal height z = GOAL_H (640)
    pts.push_back({s.x, s.y, GOAL_H});

    // Top ramp: center at (s.x + s.nx * R_TOP, s.y + s.ny * R_TOP, HEIGHT - R_TOP)
    // angle beta from 0 (wall at z=1536) to pi/2 (ceiling at z=2048)
    for (int i = 0; i <= TOP_SEGS; ++i) {
        float b = 0.5f * PI * (static_cast<float>(i) / TOP_SEGS);
        float d = R_TOP * (1.0f - std::cos(b));
        float z = (HEIGHT - R_TOP) + R_TOP * std::sin(b);
        pts.push_back({s.x + s.nx * d, s.y + s.ny * d, z});
    }

    return pts;
}

V3 EvalProfileNormal(const Station& s, int ringIdx) {
    if (ringIdx <= BOT_SEGS) {
        float a = 0.5f * PI * (static_cast<float>(ringIdx) / BOT_SEGS);
        return {s.nx * std::sin(a), s.ny * std::sin(a), std::cos(a)};
    }
    if (ringIdx == BOT_SEGS + 1) {
        return {s.nx, s.ny, 0.0f};
    }
    int ti = ringIdx - (BOT_SEGS + 2);
    float b = 0.5f * PI * (static_cast<float>(ti) / TOP_SEGS);
    return {s.nx * std::cos(b), s.ny * std::cos(b), -std::sin(b)};
}

// Build one goal interior + rounded goal opening frame
// signY = -1 for Blue goal (y in [-5120, -6000]), +1 for Orange goal (y in [+5120, +6000])
void AddGoalMesh(MeshBuilder& mb, float signY, uint8_t tag) {
    // 2D rounded-rectangle cross-section of the goal tunnel in (X, Z)
    // Traversing from bottom-right (x=800, z=0) -> right fillet -> right wall ->
    // top-right fillet -> ceiling -> top-left fillet -> left wall -> left fillet -> bottom-left (-800, 0)
    struct XZ { float x, z, nx, nz; };
    std::vector<XZ> loop;

    constexpr int COR_SEGS = 6;
    const float xInner = GOAL_HALF_W - GOAL_CORNER_R; // 800
    const float zTopInner = GOAL_H - GOAL_CORNER_R;   // 544

    // Floor center to bottom-right start (matches perimeter stations at 0, 448, 800)
    loop.push_back({0.0f, 0.0f, 0.0f, 1.0f});
    loop.push_back({448.0f, 0.0f, 0.0f, 1.0f});
    loop.push_back({xInner, 0.0f, 0.0f, 1.0f});

    // Bottom-right corner fillet: center (xInner, GOAL_CORNER_R), angle -pi/2 -> 0
    for (int i = 1; i <= COR_SEGS; ++i) {
        float a = -0.5f * PI + 0.5f * PI * (static_cast<float>(i) / COR_SEGS);
        float cx = std::cos(a), sz = std::sin(a);
        loop.push_back({xInner + GOAL_CORNER_R * cx, GOAL_CORNER_R + GOAL_CORNER_R * sz, -cx, -sz});
    }

    // Right wall straight up to zTopInner
    loop.push_back({GOAL_HALF_W, zTopInner, -1.0f, 0.0f});

    // Top-right corner fillet: center (xInner, zTopInner), angle 0 -> pi/2
    for (int i = 1; i <= COR_SEGS; ++i) {
        float a = 0.5f * PI * (static_cast<float>(i) / COR_SEGS);
        float cx = std::cos(a), sz = std::sin(a);
        loop.push_back({xInner + GOAL_CORNER_R * cx, zTopInner + GOAL_CORNER_R * sz, -cx, -sz});
    }

    // Ceiling stations (matches perimeter stations at +800, +448, 0, -448, -800)
    loop.push_back({448.0f, GOAL_H, 0.0f, -1.0f});
    loop.push_back({0.0f, GOAL_H, 0.0f, -1.0f});
    loop.push_back({-448.0f, GOAL_H, 0.0f, -1.0f});

    // Top-left corner fillet: center (-xInner, zTopInner), angle pi/2 -> pi
    loop.push_back({-xInner, GOAL_H, 0.0f, -1.0f});
    for (int i = 1; i <= COR_SEGS; ++i) {
        float a = 0.5f * PI + 0.5f * PI * (static_cast<float>(i) / COR_SEGS);
        float cx = std::cos(a), sz = std::sin(a);
        loop.push_back({-xInner + GOAL_CORNER_R * cx, zTopInner + GOAL_CORNER_R * sz, -cx, -sz});
    }

    // Left wall straight down to GOAL_CORNER_R
    loop.push_back({-GOAL_HALF_W, GOAL_CORNER_R, 1.0f, 0.0f});

    // Bottom-left corner fillet: center (-xInner, GOAL_CORNER_R), angle pi -> 3pi/2
    for (int i = 1; i <= COR_SEGS; ++i) {
        float a = PI + 0.5f * PI * (static_cast<float>(i) / COR_SEGS);
        float cx = std::cos(a), sz = std::sin(a);
        loop.push_back({-xInner + GOAL_CORNER_R * cx, GOAL_CORNER_R + GOAL_CORNER_R * sz, -cx, -sz});
    }

    // Close back to floor center (-448 -> 0)
    loop.push_back({-448.0f, 0.0f, 0.0f, 1.0f});
    loop.push_back({0.0f, 0.0f, 0.0f, 1.0f});

    // Helper to project a point on the back-wall frame (|x|=896, z=640) to the rounded opening
    // Notice the back-wall perimeter cutout is the rectangle [-896, +896] x [0, 640].
    // We fill the two small corner gussets on y = signY * EXT_Y between the square cutout corners
    // (+/-896, 640) and the rounded top goal corners (R=96), PLUS the bottom-corner gussets
    // (+/-896, 0) to the bottom fillet (R=96)!
    {
        float yFront = signY * EXT_Y;
        V3 backNormal = {0.0f, -signY, 0.0f};

        // Top-right gusset: corner (896, 640) to top-right fillet points
        V3 trCorner = {GOAL_HALF_W, yFront, GOAL_H};
        for (int i = 0; i < COR_SEGS; ++i) {
            float a0 = 0.5f * PI * (static_cast<float>(i) / COR_SEGS);
            float a1 = 0.5f * PI * (static_cast<float>(i + 1) / COR_SEGS);
            V3 p0 = {xInner + GOAL_CORNER_R * std::cos(a0), yFront, zTopInner + GOAL_CORNER_R * std::sin(a0)};
            V3 p1 = {xInner + GOAL_CORNER_R * std::cos(a1), yFront, zTopInner + GOAL_CORNER_R * std::sin(a1)};
            mb.AddTri(trCorner, p0, p1, backNormal, 1);
        }

        // Top-left gusset: corner (-896, 640) to top-left fillet points
        V3 tlCorner = {-GOAL_HALF_W, yFront, GOAL_H};
        for (int i = 0; i < COR_SEGS; ++i) {
            float a0 = 0.5f * PI + 0.5f * PI * (static_cast<float>(i) / COR_SEGS);
            float a1 = 0.5f * PI + 0.5f * PI * (static_cast<float>(i + 1) / COR_SEGS);
            V3 p0 = {-xInner + GOAL_CORNER_R * std::cos(a0), yFront, zTopInner + GOAL_CORNER_R * std::sin(a0)};
            V3 p1 = {-xInner + GOAL_CORNER_R * std::cos(a1), yFront, zTopInner + GOAL_CORNER_R * std::sin(a1)};
            mb.AddTri(tlCorner, p0, p1, backNormal, 1);
        }

        // Bottom-right & bottom-left gussets (fill the tiny 96x96 bottom corners at yFront)
        V3 brCorner = {GOAL_HALF_W, yFront, 0.0f};
        for (int i = 0; i < COR_SEGS; ++i) {
            float a0 = -0.5f * PI + 0.5f * PI * (static_cast<float>(i) / COR_SEGS);
            float a1 = -0.5f * PI + 0.5f * PI * (static_cast<float>(i + 1) / COR_SEGS);
            V3 p0 = {xInner + GOAL_CORNER_R * std::cos(a0), yFront, GOAL_CORNER_R + GOAL_CORNER_R * std::sin(a0)};
            V3 p1 = {xInner + GOAL_CORNER_R * std::cos(a1), yFront, GOAL_CORNER_R + GOAL_CORNER_R * std::sin(a1)};
            mb.AddTri(brCorner, p0, p1, backNormal, 5);
        }

        V3 blCorner = {-GOAL_HALF_W, yFront, 0.0f};
        for (int i = 0; i < COR_SEGS; ++i) {
            float a0 = PI + 0.5f * PI * (static_cast<float>(i) / COR_SEGS);
            float a1 = PI + 0.5f * PI * (static_cast<float>(i + 1) / COR_SEGS);
            V3 p0 = {-xInner + GOAL_CORNER_R * std::cos(a0), yFront, GOAL_CORNER_R + GOAL_CORNER_R * std::sin(a0)};
            V3 p1 = {-xInner + GOAL_CORNER_R * std::cos(a1), yFront, GOAL_CORNER_R + GOAL_CORNER_R * std::sin(a1)};
            mb.AddTri(blCorner, p0, p1, backNormal, 5);
        }
    }

    // Sweep the goal tunnel along depth d from 0 (y=±5120) to GOAL_DEPTH (y=±6000)
    // First straight section: d = 0 -> (GOAL_DEPTH - GOAL_BACK_R) = 680
    // Then curved back-wall transition: d = 680 -> 880 shrinking loop smoothly inward by GOAL_BACK_R
    struct DepthSlice {
        float y;
        float shrink; // inward offset along (nx, nz)
        float ny;     // inward Y normal component
        float nScale; // inward (nx, nz) normal scale
    };

    std::vector<DepthSlice> slices;
    const float straightDepth = GOAL_DEPTH - GOAL_BACK_R; // 680

    // Straight tunnel slices (including small lip at d=GOAL_LIP_R for clean mesh density)
    const float straightDs[] = {0.0f, GOAL_LIP_R, 240.0f, 480.0f, straightDepth};
    for (float d : straightDs) {
        slices.push_back({signY * (EXT_Y + d), 0.0f, 0.0f, 1.0f});
    }

    // Curved back of net: circular quarter-arc from straight wall into flat back plane at |y|=6000
    constexpr int BACK_SEGS = 6;
    for (int i = 1; i <= BACK_SEGS; ++i) {
        float a = 0.5f * PI * (static_cast<float>(i) / BACK_SEGS);
        float d = straightDepth + GOAL_BACK_R * std::sin(a);
        float shrink = GOAL_BACK_R * (1.0f - std::cos(a));
        slices.push_back({
            signY * (EXT_Y + d),
            shrink,
            -signY * std::sin(a),
            std::cos(a),
        });
    }

    auto evalSlicePoint = [&](const XZ& pt, const DepthSlice& sl) -> V3 {
        // Clamp shrink so left/right don't cross x=0 and top/bottom don't cross z=320
        float x = pt.x + pt.nx * sl.shrink;
        float z = pt.z + pt.nz * sl.shrink;
        // Preserve goal floor flush at z=0 up to back ramp
        if (pt.z < 0.01f && pt.nz > 0.99f) {
            x = pt.x;
            z = sl.shrink;
        }
        return {x, sl.y, z};
    };

    for (size_t s = 0; s + 1 < slices.size(); ++s) {
        const auto& sl0 = slices[s];
        const auto& sl1 = slices[s + 1];
        for (size_t i = 0; i + 1 < loop.size(); ++i) {
            const auto& p0 = loop[i];
            const auto& p1 = loop[i + 1];

            V3 a = evalSlicePoint(p0, sl0);
            V3 b = evalSlicePoint(p1, sl0);
            V3 c = evalSlicePoint(p1, sl1);
            V3 d = evalSlicePoint(p0, sl1);

            V3 avgN = {
                0.5f * (p0.nx + p1.nx) * 0.5f * (sl0.nScale + sl1.nScale),
                0.5f * (sl0.ny + sl1.ny),
                0.5f * (p0.nz + p1.nz) * 0.5f * (sl0.nScale + sl1.nScale),
            };
            // Skip floor strip inside straight section (floor is covered by flat floor plane,
            // but keep it for visual completeness with floor tag!)
            bool isFlatFloor = (s < 4 && p0.z < 0.01f && p1.z < 0.01f);
            mb.AddQuad(a, b, c, d, avgN, isFlatFloor ? 0 : tag);
        }
    }

    // Cap the flat back plane of the goal at y = signY * (EXT_Y + GOAL_DEPTH)
    const auto& lastSlice = slices.back();
    V3 backCenter = {0.0f, lastSlice.y, GOAL_H * 0.5f};
    V3 backNorm = {0.0f, -signY, 0.0f};
    for (size_t i = 0; i + 1 < loop.size(); ++i) {
        V3 a = evalSlicePoint(loop[i], lastSlice);
        V3 b = evalSlicePoint(loop[i + 1], lastSlice);
        mb.AddTri(backCenter, a, b, backNorm, tag);
    }
}

// Helper to serialize selected tags of an ArenaMeshData into RocketSim's .cmf format
std::vector<uint8_t> SerializeCMFByTagFilter(const ArenaMeshData& meshData, bool skipFloor, bool skipCeiling) {
    const size_t totalTris = meshData.indices.size() / 3;
    std::vector<int32_t> triIndices;
    triIndices.reserve(meshData.indices.size());

    std::vector<int32_t> vertRemap(meshData.verticesUU.size() / 3, -1);
    std::vector<float> compactVertsBT;
    compactVertsBT.reserve(meshData.verticesUU.size());

    for (size_t t = 0; t < totalTris; ++t) {
        uint8_t tag = meshData.surfaceTags[t];
        if (skipFloor && tag == 0) continue;
        if (skipCeiling && tag == 2) continue;

        for (int k = 0; k < 3; ++k) {
            uint32_t origIdx = meshData.indices[t * 3 + k];
            int32_t newIdx = vertRemap[origIdx];
            if (newIdx == -1) {
                newIdx = static_cast<int32_t>(compactVertsBT.size() / 3);
                vertRemap[origIdx] = newIdx;
                compactVertsBT.push_back(meshData.verticesUU[origIdx * 3 + 0] * UU_TO_BT);
                compactVertsBT.push_back(meshData.verticesUU[origIdx * 3 + 1] * UU_TO_BT);
                compactVertsBT.push_back(meshData.verticesUU[origIdx * 3 + 2] * UU_TO_BT);
            }
            triIndices.push_back(newIdx);
        }
    }

    const int32_t numTris = static_cast<int32_t>(triIndices.size() / 3);
    const int32_t numVerts = static_cast<int32_t>(compactVertsBT.size() / 3);

    const size_t totalBytes =
        sizeof(int32_t) * 2 +
        sizeof(int32_t) * triIndices.size() +
        sizeof(float) * compactVertsBT.size();

    std::vector<uint8_t> buf(totalBytes);
    uint8_t* ptr = buf.data();

    std::memcpy(ptr, &numTris, sizeof(int32_t));
    ptr += sizeof(int32_t);
    std::memcpy(ptr, &numVerts, sizeof(int32_t));
    ptr += sizeof(int32_t);
    std::memcpy(ptr, triIndices.data(), sizeof(int32_t) * triIndices.size());
    ptr += sizeof(int32_t) * triIndices.size();
    std::memcpy(ptr, compactVertsBT.data(), sizeof(float) * compactVertsBT.size());

    return buf;
}

} // namespace

ArenaMeshData BuildSoccarArenaMesh() {
    MeshBuilder mb;
    std::vector<Station> stations = BuildPerimeterStations();
    const size_t N = stations.size();

    // Precompute vertical profiles for all perimeter stations
    std::vector<std::vector<V3>> profiles(N);
    for (size_t i = 0; i < N; ++i) {
        profiles[i] = EvalVerticalProfile(stations[i]);
    }

    const int numRings = static_cast<int>(profiles[0].size());
    const int goalTopRing = BOT_SEGS + 1; // z = GOAL_H (640)

    // 1. Sweep full 360-degree perimeter wall + bottom ramp + top ramp
    for (size_t i = 0; i < N; ++i) {
        size_t j = (i + 1) % N;
        const Station& s0 = stations[i];
        const Station& s1 = stations[j];

        // Span is inside the goal opening if BOTH endpoints are within [-896, +896] on a back wall
        bool spanIsGoalOpening =
            (std::fabs(s0.y) > EXT_Y - 1.0f && std::fabs(s1.y) > EXT_Y - 1.0f) &&
            (std::fabs(s0.x) <= GOAL_HALF_W + 0.5f && std::fabs(s1.x) <= GOAL_HALF_W + 0.5f) &&
            (s0.inGoalSpan || s1.inGoalSpan);

        int startRing = spanIsGoalOpening ? goalTopRing : 0;

        for (int r = startRing; r + 1 < numRings; ++r) {
            V3 a = profiles[i][r];
            V3 b = profiles[j][r];
            V3 c = profiles[j][r + 1];
            V3 d = profiles[i][r + 1];

            V3 n0 = EvalProfileNormal(s0, r);
            V3 n1 = EvalProfileNormal(s1, r);
            V3 n2 = EvalProfileNormal(s0, r + 1);
            V3 n3 = EvalProfileNormal(s1, r + 1);
            V3 avgN = (n0 + n1 + n2 + n3) * 0.25f;

            // Tag 5 = opaque curved lower lip where wall meets the pitch (0..rBot);
            // Tag 1 = translucent upper wall glass + top ceiling cove.
            uint8_t quadTag = (r < BOT_SEGS) ? 5 : 1;
            mb.AddQuad(a, b, c, d, avgN, quadTag);
        }
    }

    // 2. Build both goals (Blue at -Y, Orange at +Y)
    AddGoalMesh(mb, -1.0f, 3);
    AddGoalMesh(mb, +1.0f, 4);

    // 3. Build Floor (z=0) and Ceiling (z=2048) polygon fans from inner perimeter ring
    //    (used for visual rendering AND ensures watertightness!)
    V3 floorCenter = {0.0f, 0.0f, 0.0f};
    V3 ceilCenter = {0.0f, 0.0f, HEIGHT};
    V3 upN = {0.0f, 0.0f, 1.0f};
    V3 downN = {0.0f, 0.0f, -1.0f};

    for (size_t i = 0; i < N; ++i) {
        size_t j = (i + 1) % N;
        // Floor triangle (ring 0 is on z = 0)
        mb.AddTri(floorCenter, profiles[i][0], profiles[j][0], upN, 0);
        // Ceiling triangle (last ring is on z = HEIGHT)
        mb.AddTri(ceilCenter, profiles[j][numRings - 1], profiles[i][numRings - 1], downN, 2);
    }

    return std::move(mb.out);
}

ArenaMeshData BuildDropshotArenaMesh() {
    // Core 707 Hexagonal Arena matching RocketSim's exact 140 breakable hex tiles:
    //   ARENA_HEIGHT_DROPSHOT = 2024 UU
    //   TILE_WIDTH_X = 766.43 UU, ROW_OFFSET_Y = 663.75 UU, TILE_OFFSET_Y = 127.368 UU
    //   6 vertical hex walls at apothem = 4800 UU with smooth 620 UU corner fillets,
    //   bottom cove R = 220 UU (tag 5 opaque lip), top cove R = 460 UU (tag 1), ceiling z = 2024 UU (tag 2),
    //   solid outer floor apron between tile silhouette & cove (tag 5),
    //   and solid center divider beam covering |y| <= 127.368 UU (tag 5).
    constexpr float DS_HEIGHT = 2024.0f;
    constexpr float DS_APOTHEM = 4800.0f;
    constexpr float DS_R_BOT = 220.0f;
    constexpr float DS_R_TOP = 460.0f;
    constexpr float DS_R_CORNER = 620.0f;
    constexpr float SQRT3 = 1.7320508075688772935f;
    constexpr float R_HEX_WALL = DS_APOTHEM * 2.0f / SQRT3; // 5542.5626 UU
    constexpr float C_DIST = R_HEX_WALL - DS_R_CORNER * 2.0f / SQRT3;

    constexpr int CORNER_SEGS = 6; // even so step=3 hits exact ang=0 on corner 0
    constexpr int EDGE_SEGS = 6;

    std::vector<Station> rawStations;
    rawStations.reserve(6 * (CORNER_SEGS + EDGE_SEGS));

    for (int k = 0; k < 6; ++k) {
        float baseAng = k * (PI / 3.0f);
        float cx = C_DIST * std::cos(baseAng);
        float cy = C_DIST * std::sin(baseAng);

        float aStart = baseAng - (PI / 6.0f);
        float aEnd = baseAng + (PI / 6.0f);

        // Corner circular arc (steps 0 .. CORNER_SEGS)
        for (int s = 0; s <= CORNER_SEGS; ++s) {
            float t = static_cast<float>(s) / CORNER_SEGS;
            float ang = aStart + (aEnd - aStart) * t;
            float ca = std::cos(ang);
            float sa = std::sin(ang);
            rawStations.push_back({
                cx + DS_R_CORNER * ca,
                cy + DS_R_CORNER * sa,
                -ca,
                -sa,
                DS_R_BOT,
                false,
            });
        }

        // Flat side edge from corner k end to corner (k+1) start (exclusive of endpoints)
        int kNext = (k + 1) % 6;
        float nextBaseAng = kNext * (PI / 3.0f);
        float ncx = C_DIST * std::cos(nextBaseAng);
        float ncy = C_DIST * std::sin(nextBaseAng);
        float edgeOutAng = baseAng + (PI / 6.0f);
        float ecx = std::cos(edgeOutAng);
        float esy = std::sin(edgeOutAng);

        float sx0 = cx + DS_R_CORNER * ecx;
        float sy0 = cy + DS_R_CORNER * esy;
        float sx1 = ncx + DS_R_CORNER * ecx;
        float sy1 = ncy + DS_R_CORNER * esy;

        for (int s = 1; s < EDGE_SEGS; ++s) {
            float t = static_cast<float>(s) / EDGE_SEGS;
            rawStations.push_back({
                sx0 + (sx1 - sx0) * t,
                sy0 + (sy1 - sy0) * t,
                -ecx,
                -esy,
                DS_R_BOT,
                false,
            });
        }
    }

    // Rotate rawStations so index 0 is the exact +X midpoint of corner 0 (angle = 0)
    const size_t N = rawStations.size();
    std::vector<Station> stations;
    stations.reserve(N);
    const size_t startShift = CORNER_SEGS / 2;
    for (size_t i = 0; i < N; ++i) {
        stations.push_back(rawStations[(i + startShift) % N]);
    }

    // Evaluate vertical profile for each Dropshot station
    constexpr int DS_BOT_SEGS = 6;
    constexpr int DS_TOP_SEGS = 6;
    const int numRings = DS_BOT_SEGS + 1 + DS_TOP_SEGS + 1;

    std::vector<std::vector<V3>> profiles(N);
    std::vector<std::vector<V3>> profNorms(N);
    for (size_t i = 0; i < N; ++i) {
        const Station& s = stations[i];
        auto& pts = profiles[i];
        auto& nms = profNorms[i];
        pts.reserve(numRings);
        nms.reserve(numRings);

        for (int r = 0; r <= DS_BOT_SEGS; ++r) {
            float a = 0.5f * PI * (static_cast<float>(r) / DS_BOT_SEGS);
            float d = DS_R_BOT * (1.0f - std::sin(a));
            float z = DS_R_BOT * (1.0f - std::cos(a));
            pts.push_back({s.x + s.nx * d, s.y + s.ny * d, z});
            nms.push_back({s.nx * std::sin(a), s.ny * std::sin(a), std::cos(a)});
        }
        for (int r = 0; r <= DS_TOP_SEGS; ++r) {
            float b = 0.5f * PI * (static_cast<float>(r) / DS_TOP_SEGS);
            float d = DS_R_TOP * (1.0f - std::cos(b));
            float z = (DS_HEIGHT - DS_R_TOP) + DS_R_TOP * std::sin(b);
            pts.push_back({s.x + s.nx * d, s.y + s.ny * d, z});
            nms.push_back({s.nx * std::cos(b), s.ny * std::cos(b), -std::sin(b)});
        }
    }

    MeshBuilder mb;
    // 1. Sweep hexagonal walls + opaque bottom cove (tag 5) + glass upper wall & top cove (tag 1)
    for (size_t i = 0; i < N; ++i) {
        size_t j = (i + 1) % N;
        for (int r = 0; r + 1 < numRings; ++r) {
            V3 avgN = (profNorms[i][r] + profNorms[j][r] + profNorms[i][r + 1] + profNorms[j][r + 1]) * 0.25f;
            uint8_t quadTag = (r < DS_BOT_SEGS) ? 5 : 1;
            mb.AddQuad(profiles[i][r], profiles[j][r], profiles[j][r + 1], profiles[i][r + 1], avgN, quadTag);
        }
    }

    // 2. Ceiling fan (tag 2)
    V3 ceilCenter = {0.0f, 0.0f, DS_HEIGHT};
    V3 downN = {0.0f, 0.0f, -1.0f};
    for (size_t i = 0; i < N; ++i) {
        size_t j = (i + 1) % N;
        mb.AddTri(ceilCenter, profiles[j][numRings - 1], profiles[i][numRings - 1], downN, 2);
    }

    // 3. Build exact outer silhouette of the 140 Dropshot hex tiles (CCW starting at +X, y=0)
    // Matches RLConst::Dropshot constants exactly!
    constexpr float TILE_W = 7.6643f * 2.0f * 50.0f;         // 766.43 UU
    constexpr float HALF_W = 7.6643f * 50.0f;                // 383.215 UU
    constexpr float HEX_R = 8.85f * 50.0f;                   // 442.5 UU
    constexpr float HEX_HALF_R = 4.425f * 50.0f;             // 221.25 UU
    constexpr float ROW_DY = (8.85f + 4.425f) * 50.0f;       // 663.75 UU
    constexpr float MID_Y = 2.54736f * 50.0f;                // 127.368 UU
    constexpr float OUTER_MID_X = 6.5f * TILE_W;             // 4981.795 UU

    auto rowCenterX = [](int r, int j) -> float {
        int n = 13 - r;
        return (-0.5f * (n - 1) + static_cast<float>(j)) * TILE_W;
    };
    auto rowCenterY = [](int r) -> float {
        return MID_Y + static_cast<float>(r) * ROW_DY;
    };

    std::vector<V3> orangeHalf;
    orangeHalf.push_back({OUTER_MID_X, 0.0f, 0.0f});
    orangeHalf.push_back({OUTER_MID_X, MID_Y, 0.0f});
    // Right diagonal (rows 0..6)
    for (int r = 0; r <= 6; ++r) {
        int lastJ = (13 - r) - 1;
        float cx = rowCenterX(r, lastJ);
        float cy = rowCenterY(r);
        orangeHalf.push_back({cx + HALF_W, cy + HEX_HALF_R, 0.0f});
        orangeHalf.push_back({cx, cy + HEX_R, 0.0f});
    }
    // Top flat edge (row 6, j = 6 down to 1)
    {
        float cy = rowCenterY(6);
        for (int j = 6; j >= 1; --j) {
            float cx = rowCenterX(6, j);
            float cxPrev = rowCenterX(6, j - 1);
            orangeHalf.push_back({cx - HALF_W, cy + HEX_HALF_R, 0.0f});
            orangeHalf.push_back({cxPrev, cy + HEX_R, 0.0f});
        }
    }
    // Left diagonal (rows 6 down to 0)
    for (int r = 6; r >= 0; --r) {
        float cx = rowCenterX(r, 0);
        float cy = rowCenterY(r);
        orangeHalf.push_back({cx - HALF_W, cy + HEX_HALF_R, 0.0f});
        if (r > 0) {
            float prevCx = rowCenterX(r - 1, 0);
            float prevCy = rowCenterY(r - 1);
            orangeHalf.push_back({prevCx, prevCy + HEX_R, 0.0f});
        }
    }
    orangeHalf.push_back({-OUTER_MID_X, MID_Y, 0.0f});
    orangeHalf.push_back({-OUTER_MID_X, 0.0f, 0.0f});

    // Full CCW loop: orangeHalf (0..pi) + mirrored Blue half (pi..2*pi)
    std::vector<V3> tileLoop = orangeHalf;
    for (size_t i = orangeHalf.size() - 1; i-- > 1;) {
        V3 p = orangeHalf[i];
        tileLoop.push_back({p.x, -p.y, 0.0f});
    }

    auto angle0to2Pi = [](const V3& p) -> float {
        float a = std::atan2(p.y, p.x);
        if (a < 0.0f) a += 2.0f * PI;
        return a;
    };

    const size_t Nf = N;
    const size_t Nt = tileLoop.size();
    std::vector<float> angF(Nf + 1);
    std::vector<float> angT(Nt + 1);
    angF[0] = 0.0f;
    for (size_t i = 1; i < Nf; ++i) angF[i] = angle0to2Pi(profiles[i][0]);
    angF[Nf] = 2.0f * PI;

    angT[0] = 0.0f;
    for (size_t i = 1; i < Nt; ++i) angT[i] = angle0to2Pi(tileLoop[i]);
    angT[Nt] = 2.0f * PI;

    // 4. Watertight angular zipper between outer hex floor ring and tile silhouette (tag 5)
    V3 upN = {0.0f, 0.0f, 1.0f};
    size_t fi = 0, ti = 0;
    while (fi < Nf || ti < Nt) {
        const V3& pf0 = profiles[fi % Nf][0];
        const V3& pt0 = tileLoop[ti % Nt];
        if (fi < Nf && (ti == Nt || angF[fi + 1] <= angT[ti + 1])) {
            const V3& pf1 = profiles[(fi + 1) % Nf][0];
            mb.AddTri(pf0, pf1, pt0, upN, 5);
            ++fi;
        } else {
            const V3& pt1 = tileLoop[(ti + 1) % Nt];
            mb.AddTri(pf0, pt1, pt0, upN, 5);
            ++ti;
        }
    }

    // 5. Solid unbreakable center divider beam spanning y in [-MID_Y, +MID_Y] (tag 5)
    // Subdivide along X so collision triangles stay well-proportioned in Bullet BVH
    constexpr int MID_SEG_X = 16;
    for (int s = 0; s < MID_SEG_X; ++s) {
        float x0 = -OUTER_MID_X + (2.0f * OUTER_MID_X) * (static_cast<float>(s) / MID_SEG_X);
        float x1 = -OUTER_MID_X + (2.0f * OUTER_MID_X) * (static_cast<float>(s + 1) / MID_SEG_X);
        mb.AddQuad(
            {x0, -MID_Y, 0.0f},
            {x1, -MID_Y, 0.0f},
            {x1,  MID_Y, 0.0f},
            {x0,  MID_Y, 0.0f},
            upN,
            5
        );
    }

    return std::move(mb.out);
}

std::vector<uint8_t> BuildSoccarCMFBuffer(const ArenaMeshData& meshData) {
    // RocketSim's Arena::_SetupArenaCollisionShapes() adds infinite btStaticPlaneShape
    // for Floor (z=0), Ceiling (z=2048), and Side Walls (x=+/-4096).
    // Serialize walls (1), opaque lower lip (5), and goals (3, 4); skip floor (0) and ceiling (2).
    return SerializeCMFByTagFilter(meshData, true, true);
}

std::vector<uint8_t> BuildDropshotCMFBuffer(const ArenaMeshData& meshData) {
    // In Dropshot, RocketSim adds btStaticPlaneShape for Ceiling (z=2024) and DROPSHOT_FLOOR (cars only),
    // plus 140 btConvexHullShape tiles for the ball.
    // Serialize all walls (1), opaque cove/apron/center divider (5); skip ceiling (2).
    return SerializeCMFByTagFilter(meshData, false, true);
}

} // namespace CarSoccer
