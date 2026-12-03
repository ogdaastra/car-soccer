#include "SoccarArenaMesh.h"
#include "../rocketsim/src/RocketSim.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <map>
#include <vector>

#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#define EXPORT_FN extern "C" EMSCRIPTEN_KEEPALIVE
#else
#define EXPORT_FN extern "C"
#endif

using namespace RocketSim;

namespace {

constexpr int STATE_FLOATS = 280;
constexpr int NUM_BOOST_PADS = 34;
constexpr int NUM_DROPSHOT_TILES = 140;
constexpr int MAX_CARS = 8;
constexpr int MULTI_CAR_STRIDE = 40;

Arena* g_arena = nullptr;
Car* g_car = nullptr; // Convenience pointer to g_cars[g_localSlot]
std::vector<Car*> g_cars;
int g_carTeams[MAX_CARS] = {};
int g_carBodies[MAX_CARS] = {};
bool g_carAirPitchSafety[MAX_CARS] = {};
uint64_t g_carLastBallHitTick[MAX_CARS] = {};
int g_localSlot = 0;

int g_gameMode = 0; // 0 = Soccar, 1 = Heatseeker, 2 = Dropshot
CarSoccer::ArenaMeshData g_arenaMesh;
CarSoccer::ArenaMeshData g_dropshotArenaMesh;
float g_stateBuf[STATE_FLOATS] = {};
float g_multiCarBuf[MAX_CARS * MULTI_CAR_STRIDE] = {};
float g_dropshotTilePosBuf[NUM_DROPSHOT_TILES * 2] = {};
uint8_t g_dropshotTileStateBuf[NUM_DROPSHOT_TILES] = {};

bool g_infiniteBoost = true;
bool g_carsFrozen = false;
int g_carBodyIndex = 0; // 0=Octane, 1=Dominus, 2=Plank, 3=Breakout, 4=Hybrid, 5=Merc, 6=Fennec (Octane hitbox)
float g_dodgeDeadzone = 0.5f;
float g_steerSensitivity = 1.0f;
float g_aerialSensitivity = 1.0f;
bool g_airPitchSafety = false;
int g_goalScoredTeam = -1;
float g_goalSpeedKmh = 0.0f;
int g_postGoalTicks = 0;
uint64_t g_lastBallHitTick = 0;
int g_lastTouchSlot = -1;
Vec g_lastBallHitExtraVel = {0, 0, 0};
Vec g_lastBallHitRelPos = {0, 0, 0};

GameMode ToRocketSimGameMode(int mode) {
    switch (mode) {
        case 1: return GameMode::HEATSEEKER;
        case 2: return GameMode::DROPSHOT;
        case 3: return GameMode::SNOWDAY;
        case 4: return GameMode::HOOPS;
        default: return GameMode::SOCCAR;
    }
}

// Exact Rocket League ScoreSlomoCurve (notes/match-rules-audit.md MR-6.1..6.6):
// Keys over post-goal game seconds: (0.125, 1.0) -> (0.225, 0.1875) -> (0.625, 1.0)
float EvalScoreSlomoCurve(float gameSeconds) {
    if (gameSeconds <= 0.125f) return 1.0f;
    if (gameSeconds <= 0.225f) {
        float u = (gameSeconds - 0.125f) / 0.100f;
        return 1.0f + (0.1875f - 1.0f) * u;
    }
    if (gameSeconds <= 0.625f) {
        float u = (gameSeconds - 0.225f) / 0.400f;
        return 0.1875f + (1.0f - 0.1875f) * u;
    }
    return 1.0f;
}

const CarConfig& GetCarConfigByIndex(int idx) {
    switch (idx) {
        case 1: return CAR_CONFIG_DOMINUS;
        case 2: return CAR_CONFIG_PLANK;
        case 3: return CAR_CONFIG_BREAKOUT;
        case 4: return CAR_CONFIG_HYBRID;
        case 5: return CAR_CONFIG_MERC;
        case 6: return CAR_CONFIG_OCTANE; // Fennec uses the exact Octane hitbox in Rocket League
        case 7: {
            // "Juggernaut" boss body: every length of the Octane doubled (hitbox, wheels, suspension)
            static CarConfig big = [] {
                CarConfig c = CAR_CONFIG_OCTANE;
                const float k = 2.0f;
                c.hitboxSize = c.hitboxSize * k;
                c.hitboxPosOffset = c.hitboxPosOffset * k;
                for (WheelPairConfig* w : { &c.frontWheels, &c.backWheels }) {
                    w->wheelRadius *= k;
                    w->suspensionRestLength *= k;
                    w->connectionPointOffset = w->connectionPointOffset * k;
                }
                return c;
            }();
            return big;
        }
        default: return CAR_CONFIG_OCTANE;
    }
}

void CacheDropshotTilePositions() {
    for (int team = 0; team <= 1; ++team) {
        for (int i = 0; i < RLConst::Dropshot::NUM_TILES_PER_TEAM; ++i) {
            Vec p = DropshotTiles::GetTilePos(team, i);
            int flat = team * RLConst::Dropshot::NUM_TILES_PER_TEAM + i;
            g_dropshotTilePosBuf[flat * 2 + 0] = p.x;
            g_dropshotTilePosBuf[flat * 2 + 1] = p.y;
        }
    }
}

void SyncMultiCarBuffer() {
    const int count = std::min<int>(static_cast<int>(g_cars.size()), MAX_CARS);
    for (int slot = 0; slot < count; ++slot) {
        Car* car = g_cars[slot];
        if (!car) continue;
        CarState cs = car->GetState();

        if (cs.ballHitInfo.isValid && cs.ballHitInfo.tickCountWhenHit > g_carLastBallHitTick[slot]) {
            g_carLastBallHitTick[slot] = cs.ballHitInfo.tickCountWhenHit;
            if (cs.ballHitInfo.tickCountWhenHit >= g_lastBallHitTick) {
                g_lastBallHitTick = cs.ballHitInfo.tickCountWhenHit;
                g_lastTouchSlot = slot;
                g_lastBallHitExtraVel = cs.ballHitInfo.extraHitVel;
                g_lastBallHitRelPos = cs.ballHitInfo.relativePosOnBall;
            }
        }

        uint32_t flags = 0;
        if (cs.isOnGround) flags |= (1u << 0);
        if (cs.isSupersonic) flags |= (1u << 1);
        if (cs.isJumping) flags |= (1u << 2);
        if (cs.hasJumped) flags |= (1u << 3);
        if (cs.hasDoubleJumped) flags |= (1u << 4);
        if (cs.hasFlipped) flags |= (1u << 5);
        if (cs.isFlipping) flags |= (1u << 6);
        if (cs.isBoosting) flags |= (1u << 7);
        if (cs.isDemoed) flags |= (1u << 8);
        if (cs.isAutoFlipping) flags |= (1u << 9);

        float* out = &g_multiCarBuf[slot * MULTI_CAR_STRIDE];
        out[0] = cs.pos.x;
        out[1] = cs.pos.y;
        out[2] = cs.pos.z;
        out[3] = cs.vel.x;
        out[4] = cs.vel.y;
        out[5] = cs.vel.z;
        out[6] = cs.angVel.x;
        out[7] = cs.angVel.y;
        out[8] = cs.angVel.z;
        out[9] = cs.rotMat.forward.x;
        out[10] = cs.rotMat.forward.y;
        out[11] = cs.rotMat.forward.z;
        out[12] = cs.rotMat.right.x;
        out[13] = cs.rotMat.right.y;
        out[14] = cs.rotMat.right.z;
        out[15] = cs.rotMat.up.x;
        out[16] = cs.rotMat.up.y;
        out[17] = cs.rotMat.up.z;
        out[18] = cs.boost;
        out[19] = static_cast<float>(flags);
        out[20] = cs.demoRespawnTimer;
        out[21] = static_cast<float>(g_carTeams[slot]);
        out[22] = static_cast<float>(g_carBodies[slot]);
        out[23] = car->_bulletVehicle.getForwardSpeed() * BT_TO_UU;
        for (int w = 0; w < 4; ++w) {
            const auto& wi = car->_bulletVehicle.m_wheelInfo[w];
            out[24 + w] = wi.m_raycastInfo.m_suspensionLength * BT_TO_UU;
            out[28 + w] = wi.m_steerAngle;
        }
        out[32] = static_cast<float>(g_carLastBallHitTick[slot]);
        out[33] = cs.handbrakeVal;
        out[34] = cs.worldContact.contactNormal.x;
        out[35] = cs.worldContact.contactNormal.y;
        out[36] = cs.worldContact.contactNormal.z;
        out[37] = cs.worldContact.hasContact ? 1.0f : 0.0f;
        out[38] = cs.HasFlipOrJump() ? 1.0f : 0.0f;
        out[39] = cs.HasFlipReset() ? 1.0f : 0.0f;
    }
}

void SyncStateBuffer() {
    if (!g_arena) return;

    SyncMultiCarBuffer();

    if (!g_car && !g_cars.empty()) {
        g_localSlot = 0;
        g_car = g_cars[0];
    }
    if (!g_car) return;

    CarState cs = g_car->GetState();
    BallState bs = g_arena->ball->GetState();

    // 0..2: car.pos
    g_stateBuf[0] = cs.pos.x;
    g_stateBuf[1] = cs.pos.y;
    g_stateBuf[2] = cs.pos.z;

    // 3..5: car.vel
    g_stateBuf[3] = cs.vel.x;
    g_stateBuf[4] = cs.vel.y;
    g_stateBuf[5] = cs.vel.z;

    // 6..8: car.angVel
    g_stateBuf[6] = cs.angVel.x;
    g_stateBuf[7] = cs.angVel.y;
    g_stateBuf[8] = cs.angVel.z;

    // 9..17: car.rotMat (forward, right, up)
    g_stateBuf[9] = cs.rotMat.forward.x;
    g_stateBuf[10] = cs.rotMat.forward.y;
    g_stateBuf[11] = cs.rotMat.forward.z;
    g_stateBuf[12] = cs.rotMat.right.x;
    g_stateBuf[13] = cs.rotMat.right.y;
    g_stateBuf[14] = cs.rotMat.right.z;
    g_stateBuf[15] = cs.rotMat.up.x;
    g_stateBuf[16] = cs.rotMat.up.y;
    g_stateBuf[17] = cs.rotMat.up.z;

    // 18..31: flags & timers
    g_stateBuf[18] = cs.boost;
    g_stateBuf[19] = cs.isOnGround ? 1.0f : 0.0f;
    g_stateBuf[20] = cs.isSupersonic ? 1.0f : 0.0f;
    g_stateBuf[21] = cs.isJumping ? 1.0f : 0.0f;
    g_stateBuf[22] = cs.hasJumped ? 1.0f : 0.0f;
    g_stateBuf[23] = cs.hasDoubleJumped ? 1.0f : 0.0f;
    g_stateBuf[24] = cs.hasFlipped ? 1.0f : 0.0f;
    g_stateBuf[25] = cs.isFlipping ? 1.0f : 0.0f;
    g_stateBuf[26] = cs.airTimeSinceJump;
    g_stateBuf[27] = cs.HasFlipOrJump() ? 1.0f : 0.0f;
    g_stateBuf[28] = cs.HasFlipReset() ? 1.0f : 0.0f;
    g_stateBuf[29] = cs.handbrakeVal;
    g_stateBuf[30] = cs.isBoosting ? 1.0f : 0.0f;
    g_stateBuf[31] = cs.flipTime;

    // 32..35: wheelsWithContact
    // 36..39: suspension length UU
    // 40..43: steer angle rad
    // 44..75: wheel raycast debug info (8 floats per wheel)
    Vec groundNormSum = {0.0f, 0.0f, 0.0f};
    int worldWheelContacts = 0;
    for (int i = 0; i < 4; ++i) {
        g_stateBuf[32 + i] = cs.wheelsWithContact[i] ? 1.0f : 0.0f;
        const auto& wi = g_car->_bulletVehicle.m_wheelInfo[i];
        g_stateBuf[36 + i] = wi.m_raycastInfo.m_suspensionLength * BT_TO_UU;
        g_stateBuf[40 + i] = wi.m_steerAngle;

        if (wi.m_raycastInfo.m_isInContact && wi.m_isInContactWithWorld) {
            groundNormSum.x += wi.m_raycastInfo.m_contactNormalWS.x();
            groundNormSum.y += wi.m_raycastInfo.m_contactNormalWS.y();
            groundNormSum.z += wi.m_raycastInfo.m_contactNormalWS.z();
            worldWheelContacts++;
        }

        int base = 44 + i * 8;
        g_stateBuf[base + 0] = wi.m_raycastInfo.m_hardPointWS.x() * BT_TO_UU;
        g_stateBuf[base + 1] = wi.m_raycastInfo.m_hardPointWS.y() * BT_TO_UU;
        g_stateBuf[base + 2] = wi.m_raycastInfo.m_hardPointWS.z() * BT_TO_UU;
        g_stateBuf[base + 3] = wi.m_raycastInfo.m_contactPointWS.x() * BT_TO_UU;
        g_stateBuf[base + 4] = wi.m_raycastInfo.m_contactPointWS.y() * BT_TO_UU;
        g_stateBuf[base + 5] = wi.m_raycastInfo.m_contactPointWS.z() * BT_TO_UU;
        g_stateBuf[base + 6] = wi.m_raycastInfo.m_isInContact ? 1.0f : 0.0f;
        g_stateBuf[base + 7] = wi.m_wheelsRadius * BT_TO_UU;
    }

    // 76..95: ball state
    g_stateBuf[76] = bs.pos.x;
    g_stateBuf[77] = bs.pos.y;
    g_stateBuf[78] = bs.pos.z;
    g_stateBuf[79] = bs.vel.x;
    g_stateBuf[80] = bs.vel.y;
    g_stateBuf[81] = bs.vel.z;
    g_stateBuf[82] = bs.angVel.x;
    g_stateBuf[83] = bs.angVel.y;
    g_stateBuf[84] = bs.angVel.z;
    g_stateBuf[85] = bs.rotMat.forward.x;
    g_stateBuf[86] = bs.rotMat.forward.y;
    g_stateBuf[87] = bs.rotMat.forward.z;
    g_stateBuf[88] = bs.rotMat.right.x;
    g_stateBuf[89] = bs.rotMat.right.y;
    g_stateBuf[90] = bs.rotMat.right.z;
    g_stateBuf[91] = bs.rotMat.up.x;
    g_stateBuf[92] = bs.rotMat.up.y;
    g_stateBuf[93] = bs.rotMat.up.z;
    g_stateBuf[94] = static_cast<float>(g_goalScoredTeam);
    g_stateBuf[95] = g_goalSpeedKmh;

    // 96..111: meta & hitbox
    g_stateBuf[96] = static_cast<float>(g_arena->tickCount);
    g_stateBuf[97] = g_car->config.hitboxSize.x;
    g_stateBuf[98] = g_car->config.hitboxSize.y;
    g_stateBuf[99] = g_car->config.hitboxSize.z;
    g_stateBuf[100] = g_car->config.hitboxPosOffset.x;
    g_stateBuf[101] = g_car->config.hitboxPosOffset.y;
    g_stateBuf[102] = g_car->config.hitboxPosOffset.z;
    g_stateBuf[103] = static_cast<float>(g_lastBallHitTick);
    g_stateBuf[104] = g_lastBallHitExtraVel.x;
    g_stateBuf[105] = g_lastBallHitExtraVel.y;
    g_stateBuf[106] = g_lastBallHitExtraVel.z;
    g_stateBuf[107] = g_infiniteBoost ? 1.0f : 0.0f;
    g_stateBuf[108] = static_cast<float>(g_carBodies[g_localSlot]);
    g_stateBuf[109] = g_car->_bulletVehicle.getForwardSpeed() * BT_TO_UU;
    g_stateBuf[110] = cs.isAutoFlipping ? 1.0f : 0.0f;
    g_stateBuf[111] = cs.airTime;

    // 112..247: 34 boost pads (x, y, z, cooldown)
    const auto& pads = g_arena->GetBoostPads();
    int padCount = std::min<int>(static_cast<int>(pads.size()), NUM_BOOST_PADS);
    for (int i = 0; i < padCount; ++i) {
        int base = 112 + i * 4;
        const auto& cfg = pads[i]->config;
        auto ps = pads[i]->GetState();
        g_stateBuf[base + 0] = cfg.pos.x;
        g_stateBuf[base + 1] = cfg.pos.y;
        g_stateBuf[base + 2] = cfg.pos.z;
        g_stateBuf[base + 3] = ps.isActive ? 0.0f : ps.cooldown;
    }
    for (int i = padCount; i < NUM_BOOST_PADS; ++i) {
        int base = 112 + i * 4;
        g_stateBuf[base + 0] = 0.0f;
        g_stateBuf[base + 1] = 0.0f;
        g_stateBuf[base + 2] = -9999.0f;
        g_stateBuf[base + 3] = 99.0f;
    }

    // 248..255: extended contact & VFX telemetry
    g_stateBuf[248] = cs.worldContact.hasContact ? 1.0f : 0.0f;
    g_stateBuf[249] = cs.worldContact.contactNormal.x;
    g_stateBuf[250] = cs.worldContact.contactNormal.y;
    g_stateBuf[251] = cs.worldContact.contactNormal.z;
    g_stateBuf[252] = g_lastBallHitRelPos.x;
    g_stateBuf[253] = g_lastBallHitRelPos.y;
    g_stateBuf[254] = g_lastBallHitRelPos.z;
    g_stateBuf[255] = cs.supersonicTime;

    // 256..271: ball explode, goal explosion shockwave, post-goal slow-mo, wheel ground normal, demo state
    const auto& ex = g_arena->goalExplosion;
    const bool hitCar = std::find(ex.hitCars.begin(), ex.hitCars.end(), g_car->id) != ex.hitCars.end();
    g_stateBuf[256] = bs.isExploded ? 1.0f : 0.0f;
    g_stateBuf[257] = ex.active ? 1.0f : 0.0f;
    g_stateBuf[258] = ex.origin.x;
    g_stateBuf[259] = ex.origin.y;
    g_stateBuf[260] = ex.origin.z;
    g_stateBuf[261] = (ex.active || g_goalScoredTeam != -1) ? std::min(ex.lifeTime * 10000.0f, 3000.0f) : 0.0f;
    g_stateBuf[262] = ex.lifeTime;
    g_stateBuf[263] = hitCar ? 1.0f : 0.0f;
    g_stateBuf[264] = static_cast<float>(g_postGoalTicks);
    g_stateBuf[265] = (g_goalScoredTeam != -1) ? EvalScoreSlomoCurve(static_cast<float>(g_postGoalTicks) / 120.0f) : 1.0f;

    Vec groundNorm = {0.0f, 0.0f, 1.0f};
    if (worldWheelContacts > 0 && groundNormSum.LengthSq() > 1e-6f) {
        groundNorm = groundNormSum.Normalized();
    } else if (cs.isOnGround) {
        groundNorm = cs.rotMat.up;
    }
    g_stateBuf[266] = groundNorm.x;
    g_stateBuf[267] = groundNorm.y;
    g_stateBuf[268] = groundNorm.z;
    g_stateBuf[269] = cs.isDemoed ? 1.0f : 0.0f;
    g_stateBuf[270] = cs.demoRespawnTimer;
    g_stateBuf[271] = static_cast<float>(g_lastTouchSlot);

    // 272..279: GameMode, Heatseeker & Dropshot telemetry
    g_stateBuf[272] = static_cast<float>(g_gameMode);
    g_stateBuf[273] = (g_gameMode == 1) ? bs.hsInfo.curTargetSpeed : 0.0f;
    g_stateBuf[274] = (g_gameMode == 1) ? bs.hsInfo.yTargetDir : 0.0f;
    g_stateBuf[275] = (g_gameMode == 2) ? static_cast<float>(bs.dsInfo.chargeLevel) : 0.0f;
    g_stateBuf[276] = (g_gameMode == 2) ? bs.dsInfo.accumulatedHitForce : 0.0f;
    g_stateBuf[277] = (g_gameMode == 2) ? bs.dsInfo.yTargetDir : 0.0f;
    g_stateBuf[278] = g_arena->GetMutatorConfig().ballRadius;
    g_stateBuf[279] = 0.0f;

    if (g_gameMode == 2) {
        const auto& tiles = g_arena->_dropshotTilesState;
        for (int team = 0; team <= 1; ++team) {
            for (int i = 0; i < RLConst::Dropshot::NUM_TILES_PER_TEAM; ++i) {
                g_dropshotTileStateBuf[team * RLConst::Dropshot::NUM_TILES_PER_TEAM + i] =
                    tiles.states[team][i].damageState;
            }
        }
    }
}

void SpawnAtKickoff(int preset) {
    if (!g_arena || !g_car) return;

    CarState cs;
    const bool modeStartsFullBoost = (g_gameMode == 1 || g_gameMode == 2);
    cs.boost = (g_infiniteBoost || modeStartsFullBoost) ? 100.0f : RLConst::BOOST_SPAWN_AMOUNT;
    cs.isOnGround = true;

    if (g_gameMode == 2) {
        // Dropshot kickoff positions inside Core 707 hexagon
        switch (preset) {
            case 1:
                cs.pos = {-256.0f, -3576.0f, RLConst::CAR_SPAWN_REST_Z + 1.5f};
                cs.rotMat = Angle(static_cast<float>(M_PI) * 0.5f, 0.0f, 0.0f).ToRotMat();
                break;
            case 2:
                cs.pos = {256.0f, -3576.0f, RLConst::CAR_SPAWN_REST_Z + 1.5f};
                cs.rotMat = Angle(static_cast<float>(M_PI) * 0.5f, 0.0f, 0.0f).ToRotMat();
                break;
            case 3:
                cs.pos = {-1867.0f, -2380.0f, RLConst::CAR_SPAWN_REST_Z + 1.5f};
                cs.rotMat = Angle(static_cast<float>(M_PI) * 0.25f, 0.0f, 0.0f).ToRotMat();
                break;
            case 4:
                cs.pos = {1867.0f, -2380.0f, RLConst::CAR_SPAWN_REST_Z + 1.5f};
                cs.rotMat = Angle(static_cast<float>(M_PI) * 0.75f, 0.0f, 0.0f).ToRotMat();
                break;
            case 5:
                cs.pos = {0.0f, -1950.0f, RLConst::CAR_SPAWN_REST_Z + 1.5f};
                cs.rotMat = Angle(static_cast<float>(M_PI) * 0.5f, 0.0f, 0.0f).ToRotMat();
                break;
            case 0:
            default:
                cs.pos = {0.0f, -4088.0f, RLConst::CAR_SPAWN_REST_Z + 1.5f};
                cs.rotMat = Angle(static_cast<float>(M_PI) * 0.5f, 0.0f, 0.0f).ToRotMat();
                break;
        }
    } else if (g_gameMode == 1) {
        // Heatseeker defending spawn facing Orange net
        switch (preset) {
            case 1:
                cs.pos = {-1000.0f, -4620.0f, RLConst::CAR_SPAWN_REST_Z};
                break;
            case 2:
                cs.pos = {1000.0f, -4620.0f, RLConst::CAR_SPAWN_REST_Z};
                break;
            case 3:
                cs.pos = {-2000.0f, -4620.0f, RLConst::CAR_SPAWN_REST_Z};
                break;
            case 4:
                cs.pos = {2000.0f, -4620.0f, RLConst::CAR_SPAWN_REST_Z};
                break;
            case 5:
            case 0:
            default:
                cs.pos = {0.0f, -4050.0f, RLConst::CAR_SPAWN_REST_Z};
                break;
        }
        cs.rotMat = Angle(static_cast<float>(M_PI) * 0.5f, 0.0f, 0.0f).ToRotMat();
    } else {
        switch (preset) {
            case 1:
                cs.pos = {-256.0f, -3840.0f, RLConst::CAR_SPAWN_REST_Z};
                cs.rotMat = Angle(static_cast<float>(M_PI) * 0.5f, 0.0f, 0.0f).ToRotMat();
                break;
            case 2:
                cs.pos = {256.0f, -3840.0f, RLConst::CAR_SPAWN_REST_Z};
                cs.rotMat = Angle(static_cast<float>(M_PI) * 0.5f, 0.0f, 0.0f).ToRotMat();
                break;
            case 3:
                cs.pos = {-2048.0f, -2560.0f, RLConst::CAR_SPAWN_REST_Z};
                cs.rotMat = Angle(static_cast<float>(M_PI) * 0.25f, 0.0f, 0.0f).ToRotMat();
                break;
            case 4:
                cs.pos = {2048.0f, -2560.0f, RLConst::CAR_SPAWN_REST_Z};
                cs.rotMat = Angle(static_cast<float>(M_PI) * 0.75f, 0.0f, 0.0f).ToRotMat();
                break;
            case 5:
                cs.pos = {0.0f, -1800.0f, RLConst::CAR_SPAWN_REST_Z};
                cs.rotMat = Angle(static_cast<float>(M_PI) * 0.5f, 0.0f, 0.0f).ToRotMat();
                break;
            case 0:
            default:
                cs.pos = {0.0f, -4608.0f, RLConst::CAR_SPAWN_REST_Z};
                cs.rotMat = Angle(static_cast<float>(M_PI) * 0.5f, 0.0f, 0.0f).ToRotMat();
                break;
        }
    }

    g_car->SetState(cs);
    g_car->controls = CarControls();

    BallState bs;
    if (g_gameMode == 1) {
        // Exact RL Heatseeker kickoff loft on Blue's side (BALL_START_POS is already y=-2220 on Blue's half!)
        static int s_hsServeSide = 0;
        float sideSign = (preset == 2 || preset == 4)
            ? -1.0f
            : (preset == 1 || preset == 3)
                ? 1.0f
                : ((s_hsServeSide++ % 2 == 0) ? 1.0f : -1.0f);
        bs.pos = RLConst::Heatseeker::BALL_START_POS * Vec(sideSign, 1.0f, 1.0f);
        bs.vel = RLConst::Heatseeker::BALL_START_VEL;
        bs.angVel = {0.0f, 0.0f, 0.0f};
        bs.hsInfo.yTargetDir = 0.0f;
        bs.hsInfo.curTargetSpeed = RLConst::Heatseeker::INITIAL_TARGET_SPEED;
        bs.hsInfo.timeSinceHit = 0.0f;
    } else if (g_gameMode == 2) {
        // Dropshot kickoff: ball starts centered on floor and auto-launches up at 0.26s (985 UU/s)
        bs.pos = {0.0f, 0.0f, RLConst::BALL_COLLISION_RADIUS_DROPSHOT};
        bs.vel = {0.0f, 0.0f, 0.0f};
        bs.angVel = {0.0f, 0.0f, 0.0f};
        bs.dsInfo.chargeLevel = 1;
        bs.dsInfo.accumulatedHitForce = 0.0f;
        bs.dsInfo.yTargetDir = 0.0f;
        bs.dsInfo.hasDamaged = false;
        g_arena->SetDropshotTilesState({});
    } else {
        bs.pos = {0.0f, 0.0f, RLConst::BALL_REST_Z};
        bs.vel = {0.0f, 0.0f, 0.0f};
        bs.angVel = {0.0f, 0.0f, 0.0f};
    }
    bs.isExploded = false;
    g_arena->ball->SetState(bs);
    g_arena->goalExplosion = Arena::GoalExplosion();
    g_arena->goalBallSpeed = 0.0f;

    for (BoostPad* pad : g_arena->GetBoostPads()) {
        pad->SetState(BoostPadState());
    }

    g_goalScoredTeam = -1;
    g_goalSpeedKmh = 0.0f;
    g_postGoalTicks = 0;
    g_lastTouchSlot = -1;
    g_carsFrozen = false;

    // Settle 2 ticks so suspension rays initialize cleanly
    g_arena->Step(2);
    if (g_infiniteBoost || modeStartsFullBoost) {
        g_car->_internalState.boost = 100.0f;
    }
    SyncStateBuffer();
}

void RebuildArenaForCurrentMode(bool preserveCars) {
    struct SavedCarSpec {
        int team;
        int body;
        bool airPitchSafety;
    };
    std::vector<SavedCarSpec> saved;
    if (preserveCars && !g_cars.empty()) {
        for (size_t i = 0; i < g_cars.size(); ++i) {
            saved.push_back({g_carTeams[i], g_carBodies[i], g_carAirPitchSafety[i]});
        }
    } else {
        saved.push_back({0, g_carBodyIndex, g_airPitchSafety});
    }
    int prevLocal = g_localSlot;

    if (g_arena) {
        delete g_arena;
        g_arena = nullptr;
    }
    g_cars.clear();
    g_car = nullptr;

    ArenaConfig arenaCfg;
    arenaCfg.noBallRot = false;
    arenaCfg.minPos = Vec(-5800.0f, -6000.0f, -450.0f);
    arenaCfg.maxPos = Vec( 5800.0f,  6000.0f, 2200.0f);

    g_arena = Arena::Create(ToRocketSimGameMode(g_gameMode), arenaCfg, 120.0f);

    for (size_t i = 0; i < saved.size() && i < MAX_CARS; ++i) {
        int clampedBody = std::clamp(saved[i].body, 0, 7);
        CarConfig cfg = GetCarConfigByIndex(clampedBody);
        cfg.dodgeDeadzone = g_dodgeDeadzone;
        cfg.steeringSensitivity = g_steerSensitivity;
        cfg.airControlSensitivity = g_aerialSensitivity;
        Team rlTeam = (saved[i].team == 1) ? Team::ORANGE : Team::BLUE;
        Car* car = g_arena->AddCar(rlTeam, cfg);
        g_cars.push_back(car);
        g_carTeams[i] = saved[i].team;
        g_carBodies[i] = clampedBody;
        g_carAirPitchSafety[i] = saved[i].airPitchSafety;
        g_carLastBallHitTick[i] = 0;
    }

    g_localSlot = std::clamp(prevLocal, 0, std::max(0, static_cast<int>(g_cars.size()) - 1));
    g_car = g_cars.empty() ? nullptr : g_cars[g_localSlot];
    g_carsFrozen = false;
    g_goalScoredTeam = -1;
    g_goalSpeedKmh = 0.0f;
    g_postGoalTicks = 0;
    g_lastBallHitTick = 0;
    g_lastTouchSlot = -1;
}

} // namespace

EXPORT_FN int sim_init() {
    if (RocketSim::GetStage() == RocketSimStage::UNINITIALIZED) {
        g_arenaMesh = CarSoccer::BuildSoccarArenaMesh();
        g_dropshotArenaMesh = CarSoccer::BuildDropshotArenaMesh();

        auto soccarCmf = CarSoccer::BuildSoccarCMFBuffer(g_arenaMesh);
        auto dropshotCmf = CarSoccer::BuildDropshotCMFBuffer(g_dropshotArenaMesh);

        std::map<GameMode, std::vector<FileData>> meshMap;
        meshMap[GameMode::SOCCAR].push_back(std::move(soccarCmf));
        meshMap[GameMode::DROPSHOT].push_back(std::move(dropshotCmf));
        for (auto& cmf : CarSoccer::BuildHoopsCMFBuffers()) meshMap[GameMode::HOOPS].push_back(std::move(cmf));
        RocketSim::InitFromMem(meshMap, true);

        CacheDropshotTilePositions();
    }

    g_gameMode = 0;
    RebuildArenaForCurrentMode(false);

    // Start in Free Play midfield position facing the ball
    SpawnAtKickoff(5);
    return 1;
}

EXPORT_FN void sim_set_game_mode(int mode) {
    int clamped = std::clamp(mode, 0, 4);
    if (g_arena && g_gameMode == clamped) return;
    g_gameMode = clamped;
    RebuildArenaForCurrentMode(true);
    if (g_cars.size() == 1) {
        SpawnAtKickoff(5);
    } else {
        SyncStateBuffer();
    }
}

EXPORT_FN int sim_get_game_mode() {
    return g_gameMode;
}

EXPORT_FN void sim_reset_dropshot_tiles() {
    if (!g_arena || g_gameMode != 2) return;
    g_arena->SetDropshotTilesState({});
    SyncStateBuffer();
}

// --- Multi-Car Online Match Exports ---

EXPORT_FN void sim_clear_cars() {
    if (!g_arena) return;
    for (Car* car : g_cars) {
        if (car) g_arena->RemoveCar(car->id);
    }
    g_cars.clear();
    g_car = nullptr;
    g_localSlot = 0;
    g_lastTouchSlot = -1;
    for (int i = 0; i < MAX_CARS; ++i) {
        g_carTeams[i] = 0;
        g_carBodies[i] = 0;
        g_carAirPitchSafety[i] = false;
        g_carLastBallHitTick[i] = 0;
    }
}

EXPORT_FN int sim_add_car(int team, int bodyIndex) {
    if (!g_arena) return -1;
    if (static_cast<int>(g_cars.size()) >= MAX_CARS) return -1;
    int slot = static_cast<int>(g_cars.size());
    int clampedBody = std::clamp(bodyIndex, 0, 7);
    Team rlTeam = (team == 1) ? Team::ORANGE : Team::BLUE;
    CarConfig cfg = GetCarConfigByIndex(clampedBody);
    cfg.dodgeDeadzone = g_dodgeDeadzone;
    cfg.steeringSensitivity = g_steerSensitivity;
    cfg.airControlSensitivity = g_aerialSensitivity;
    Car* car = g_arena->AddCar(rlTeam, cfg);
    g_cars.push_back(car);
    g_carTeams[slot] = (team == 1) ? 1 : 0;
    g_carBodies[slot] = clampedBody;
    g_carAirPitchSafety[slot] = false;
    g_carLastBallHitTick[slot] = 0;
    if (!g_car) {
        g_localSlot = slot;
        g_car = car;
        g_carBodyIndex = clampedBody;
    }
    SyncStateBuffer();
    return slot;
}

EXPORT_FN void sim_set_local_slot(int slot) {
    if (g_cars.empty()) return;
    g_localSlot = std::clamp(slot, 0, static_cast<int>(g_cars.size()) - 1);
    g_car = g_cars[g_localSlot];
    g_carBodyIndex = g_carBodies[g_localSlot];
    SyncStateBuffer();
}

EXPORT_FN void sim_set_car_controls(
    int slot,
    float throttle, float steer,
    float pitch, float yaw, float roll,
    int jump, int boost, int handbrake,
    int airPitchSafety
) {
    if (slot < 0 || slot >= static_cast<int>(g_cars.size())) return;
    Car* car = g_cars[slot];
    if (!car) return;
    car->controls.throttle = throttle;
    car->controls.steer = steer;
    car->controls.pitch = pitch;
    car->controls.yaw = yaw;
    car->controls.roll = roll;
    car->controls.jump = jump != 0;
    car->controls.boost = boost != 0;
    car->controls.handbrake = handbrake != 0;
    car->controls.airPitchSafety = airPitchSafety != 0;
    g_carAirPitchSafety[slot] = airPitchSafety != 0;
}

EXPORT_FN void sim_set_car_config(
    int slot, int bodyIndex, float dodgeDeadzone, float steerSens, float aerialSens
) {
    if (!g_arena || slot < 0 || slot >= static_cast<int>(g_cars.size())) return;
    int clampedBody = std::clamp(bodyIndex, 0, 7);
    float dz = std::clamp(dodgeDeadzone, 0.1f, 1.0f);
    float ss = std::clamp(steerSens, 1.0f, 10.0f);
    float as = std::clamp(aerialSens, 1.0f, 10.0f);

    Car* oldCar = g_cars[slot];
    if (g_carBodies[slot] != clampedBody && oldCar) {
        CarState prevState = oldCar->GetState();
        CarControls prevControls = oldCar->controls;
        Team rlTeam = oldCar->team;
        g_arena->RemoveCar(oldCar->id);
        CarConfig cfg = GetCarConfigByIndex(clampedBody);
        cfg.dodgeDeadzone = dz;
        cfg.steeringSensitivity = ss;
        cfg.airControlSensitivity = as;
        Car* newCar = g_arena->AddCar(rlTeam, cfg);
        prevState.pos.z = std::max(prevState.pos.z, 22.0f);
        newCar->SetState(prevState);
        newCar->controls = prevControls;
        g_cars[slot] = newCar;
        g_carBodies[slot] = clampedBody;
        if (slot == g_localSlot) {
            g_car = newCar;
            g_carBodyIndex = clampedBody;
        }
    } else if (oldCar) {
        oldCar->config.dodgeDeadzone = dz;
        oldCar->config.steeringSensitivity = ss;
        oldCar->config.airControlSensitivity = as;
    }
    SyncStateBuffer();
}

EXPORT_FN void sim_set_car_always_demo(int slot, int on) {
    if (slot < 0 || slot >= static_cast<int>(g_cars.size()) || !g_cars[slot]) return;
    g_cars[slot]->alwaysDemo = on != 0;
}

EXPORT_FN void sim_set_cars_frozen(int frozen) {
    g_carsFrozen = frozen != 0;
}

EXPORT_FN void sim_reset_match_kickoff(int seed) {
    if (!g_arena) return;
    MutatorConfig mut = g_arena->GetMutatorConfig();
    const bool modeFullBoost = (g_gameMode == 1 || g_gameMode == 2);
    mut.carSpawnBoostAmount = (g_infiniteBoost || modeFullBoost) ? 100.0f : RLConst::BOOST_SPAWN_AMOUNT;
    mut.demoMode = DemoMode::NORMAL;
    g_arena->SetMutatorConfig(mut);

    g_arena->ResetToRandomKickoff(seed);

    for (size_t i = 0; i < g_cars.size(); ++i) {
        if (g_cars[i]) {
            g_cars[i]->controls = CarControls();
            g_cars[i]->_internalState.boost = mut.carSpawnBoostAmount;
        }
        g_carLastBallHitTick[i] = 0;
    }

    g_goalScoredTeam = -1;
    g_goalSpeedKmh = 0.0f;
    g_postGoalTicks = 0;
    g_lastBallHitTick = 0;
    g_lastTouchSlot = -1;
    g_arena->goalExplosion = Arena::GoalExplosion();
    g_arena->goalBallSpeed = 0.0f;

    // Settle 2 ticks so suspension rays initialize cleanly (without advancing Heatseeker/Dropshot kickoff velocity)
    BallState savedBall = g_arena->ball->GetState();
    g_arena->Step(2);
    if (g_gameMode == 1 || g_gameMode == 2) {
        g_arena->ball->SetState(savedBall);
    }
    for (Car* car : g_cars) {
        if (car) car->_internalState.boost = mut.carSpawnBoostAmount;
    }
    SyncStateBuffer();
}

EXPORT_FN int sim_get_car_count() {
    return static_cast<int>(g_cars.size());
}

EXPORT_FN float* sim_get_multi_car_ptr() {
    return g_multiCarBuf;
}

EXPORT_FN int sim_get_multi_car_stride() {
    return MULTI_CAR_STRIDE;
}

EXPORT_FN int sim_get_last_touch_slot() {
    return g_lastTouchSlot;
}

// --- Single-Player Backwards-Compatible Exports ---

EXPORT_FN void sim_set_controls(
    float throttle, float steer,
    float pitch, float yaw, float roll,
    int jump, int boost, int handbrake
) {
    sim_set_car_controls(
        g_localSlot, throttle, steer, pitch, yaw, roll,
        jump, boost, handbrake, g_airPitchSafety ? 1 : 0
    );
}

EXPORT_FN void sim_set_sensitivities(float steerSens, float aerialSens) {
    g_steerSensitivity = std::clamp(steerSens, 1.0f, 10.0f);
    g_aerialSensitivity = std::clamp(aerialSens, 1.0f, 10.0f);
    if (g_car) {
        g_car->config.steeringSensitivity = g_steerSensitivity;
        g_car->config.airControlSensitivity = g_aerialSensitivity;
    }
}

EXPORT_FN void sim_set_air_pitch_safety(int enabled) {
    g_airPitchSafety = enabled != 0;
    if (g_car) {
        g_car->controls.airPitchSafety = g_airPitchSafety;
        g_carAirPitchSafety[g_localSlot] = g_airPitchSafety;
    }
}

EXPORT_FN void sim_step(int ticks) {
    if (!g_arena || ticks <= 0) return;

    for (int i = 0; i < ticks; ++i) {
        if (g_carsFrozen) {
            for (Car* car : g_cars) {
                if (car) car->controls = CarControls();
            }
        }
        if (g_infiniteBoost) {
            for (Car* car : g_cars) {
                if (car) car->_internalState.boost = 100.0f;
            }
        }

        g_arena->Step(1);

        if (g_infiniteBoost) {
            for (Car* car : g_cars) {
                if (car) car->_internalState.boost = 100.0f;
            }
        }

        // Track last ball touch per tick so scorer attribution works accurately even in multi-tick batches
        for (size_t slot = 0; slot < g_cars.size(); ++slot) {
            Car* car = g_cars[slot];
            if (!car) continue;
            const auto& bhi = car->_internalState.ballHitInfo;
            if (bhi.isValid && bhi.tickCountWhenHit > g_carLastBallHitTick[slot]) {
                g_carLastBallHitTick[slot] = bhi.tickCountWhenHit;
                if (bhi.tickCountWhenHit >= g_lastBallHitTick) {
                    g_lastBallHitTick = bhi.tickCountWhenHit;
                    g_lastTouchSlot = static_cast<int>(slot);
                    g_lastBallHitExtraVel = bhi.extraHitVel;
                    g_lastBallHitRelPos = bhi.relativePosOnBall;
                }
            }
        }

        if (g_goalScoredTeam == -1 && g_arena->ball->_internalState.isExploded) {
            g_goalScoredTeam = (g_arena->goalExplosion.goalDir >= 0.0f) ? 1 : 0; // 1 = Orange net (+Y), 0 = Blue net (-Y)
            // Exact RL conversion: 1 UU/s = 1 cm/s = 0.036 km/h (captured pre-explode in Arena::Step)
            g_goalSpeedKmh = g_arena->goalBallSpeed * 0.036f;
            g_postGoalTicks = 0;
        } else if (g_goalScoredTeam != -1) {
            g_postGoalTicks++;
        }
    }

    SyncStateBuffer();
}

EXPORT_FN void sim_set_infinite_boost(int enabled) {
    g_infiniteBoost = enabled != 0;
    if (g_infiniteBoost) {
        for (Car* car : g_cars) {
            if (car) car->_internalState.boost = 100.0f;
        }
    }
    SyncStateBuffer();
}

EXPORT_FN void sim_set_dodge_deadzone(float dz) {
    g_dodgeDeadzone = std::clamp(dz, 0.1f, 1.0f);
    if (g_car) {
        g_car->config.dodgeDeadzone = g_dodgeDeadzone;
    }
}

EXPORT_FN void sim_set_car_body(int bodyIndex) {
    if (bodyIndex < 0 || bodyIndex > 6) return;
    g_carBodyIndex = bodyIndex;
    sim_set_car_config(g_localSlot, bodyIndex, g_dodgeDeadzone, g_steerSensitivity, g_aerialSensitivity);
}

EXPORT_FN void sim_reset_kickoff(int preset) {
    SpawnAtKickoff(preset);
}

EXPORT_FN void sim_clear_goal() {
    g_goalScoredTeam = -1;
    g_goalSpeedKmh = 0.0f;
    g_postGoalTicks = 0;
    if (g_arena) {
        g_arena->goalExplosion = Arena::GoalExplosion();
        g_arena->goalBallSpeed = 0.0f;
    }
    SyncStateBuffer();
}


// --- Training packs: place the ball and the local car exactly ---
EXPORT_FN void sim_set_ball_state(float px, float py, float pz, float vx, float vy, float vz, float ax, float ay, float az) {
    if (!g_arena) return;
    BallState bs = g_arena->ball->GetState();
    bs.isExploded = false;
    bs.pos = Vec(px, py, pz);
    bs.vel = Vec(vx, vy, vz);
    bs.angVel = Vec(ax, ay, az);
    g_arena->ball->SetState(bs);
    g_goalScoredTeam = -1;
    g_goalSpeedKmh = 0.0f;
    g_postGoalTicks = 0;
    g_arena->goalExplosion = Arena::GoalExplosion();
    g_arena->goalBallSpeed = 0.0f;
    SyncStateBuffer();
}

EXPORT_FN void sim_set_car_state(float px, float py, float pz, float yaw, float pitch, float roll,
                                 float vx, float vy, float vz, float boost) {
    if (!g_car) return;
    CarState cs = g_car->GetState();
    cs.pos = Vec(px, py, pz);
    cs.rotMat = Angle(yaw, pitch, roll).ToRotMat();
    cs.vel = Vec(vx, vy, vz);
    cs.angVel = Vec(0, 0, 0);
    cs.boost = std::clamp(boost, 0.0f, 100.0f);
    cs.isOnGround = pz < 40.0f;
    cs.hasJumped = false;
    cs.hasDoubleJumped = false;
    cs.hasFlipped = false;
    cs.isDemoed = false;
    g_car->SetState(cs);
    g_car->controls = CarControls();
    SyncStateBuffer();
}

EXPORT_FN void sim_freeplay_action(int actionId) {
    if (!g_arena || !g_car) return;

    CarState cs = g_car->GetState();
    BallState bs = g_arena->ball->GetState();
    const bool wasExploded = bs.isExploded;
    bs.isExploded = false;

    Vec fwd = cs.rotMat.forward;
    Vec fwd2D = Vec(fwd.x, fwd.y, 0.0f).Normalized();
    if (fwd2D.LengthSq() < 0.01f) fwd2D = {0.0f, 1.0f, 0.0f};

    g_goalScoredTeam = -1;
    g_goalSpeedKmh = 0.0f;
    g_postGoalTicks = 0;
    g_arena->goalExplosion = Arena::GoalExplosion();
    g_arena->goalBallSpeed = 0.0f;

    // Velocity-only actions (2=Pass, 3=Pop, 4=Defend Shot) respawn an exploded ball out of the net first
    if (wasExploded && (actionId == 2 || actionId == 3 || actionId == 4)) {
        bs.pos = {0.0f, 0.0f, g_arena->GetMutatorConfig().ballRadius};
        bs.vel = {0.0f, 0.0f, 0.0f};
        bs.angVel = {0.0f, 0.0f, 0.0f};
    }

    switch (actionId) {
        case 1: {
            // Start Dribble: place ball gently on top of car hood moving with car
            bs.pos = cs.pos + fwd2D * 14.0f + Vec(0.0f, 0.0f, (g_gameMode == 2) ? 142.0f : 134.0f);
            bs.vel = cs.vel + Vec(0.0f, 0.0f, 25.0f);
            bs.angVel = {0, 0, 0};
            if (g_gameMode == 1) {
                bs.hsInfo.yTargetDir = 0.0f;
                bs.hsInfo.curTargetSpeed = RLConst::Heatseeker::INITIAL_TARGET_SPEED;
                bs.hsInfo.timeSinceHit = 0.0f;
            } else if (g_gameMode == 2) {
                bs.dsInfo.yTargetDir = (g_car->team == Team::BLUE) ? 1.0f : -1.0f;
            }
            g_arena->ball->SetState(bs);
            break;
        }
        case 2: {
            // Pass Ball: launch ball smoothly toward car's path
            Vec target = cs.pos + cs.vel * 0.6f + Vec(0.0f, 0.0f, 120.0f);
            Vec delta = target - bs.pos;
            float dist = delta.Length();
            float t = std::clamp(dist / 1600.0f, 0.45f, 1.4f);
            Vec vx = Vec(delta.x / t, delta.y / t, (delta.z - 0.5f * RLConst::GRAVITY_Z * t * t) / t);
            float spd = vx.Length();
            if (spd > 2800.0f) vx = vx * (2800.0f / spd);
            bs.vel = vx;
            bs.angVel = {0, 0, 0};
            if (g_gameMode == 1) {
                bs.hsInfo.yTargetDir = 0.0f;
                bs.hsInfo.curTargetSpeed = RLConst::Heatseeker::INITIAL_TARGET_SPEED;
                bs.hsInfo.timeSinceHit = 0.0f;
            }
            g_arena->ball->SetState(bs);
            break;
        }
        case 3: {
            // Launch / Pop Ball straight up (like Hoops tip-off / Free Play pop)
            bs.vel.z = std::max(bs.vel.z, 0.0f) + 920.0f;
            bs.vel.x *= 0.6f;
            bs.vel.y *= 0.6f;
            g_arena->ball->SetState(bs);
            break;
        }
        case 4: {
            // Defend Shot: mode-tailored drill (Soccar shot, Heatseeker varied incoming homing volley, Dropshot charged slam!)
            if (g_gameMode == 1) {
                static int s_hsVolleyIdx = 0;
                const int variant = s_hsVolleyIdx++ % 4;
                float targetDir = (cs.pos.y <= 0.0f) ? -1.0f : 1.0f;
                const float spawnX = (variant == 0) ? 1650.0f : (variant == 1) ? -1650.0f : (variant == 2) ? 2350.0f : -1100.0f;
                const float spawnZ = (variant == 2) ? 720.0f : (variant == 3) ? 540.0f : 380.0f;
                const float aimX   = (variant == 0) ? -1150.0f : (variant == 1) ? 1150.0f : (variant == 2) ? -1550.0f : 650.0f;
                const float aimZ   = (variant == 2) ? 780.0f : 500.0f;
                bs.pos = {spawnX, -targetDir * 3300.0f, spawnZ};
                Vec dir = Vec(aimX, targetDir * 3200.0f, aimZ).Normalized();
                bs.vel = dir * RLConst::Heatseeker::INITIAL_TARGET_SPEED;
                bs.angVel = {0, 0, 0};
                bs.hsInfo.yTargetDir = targetDir;
                bs.hsInfo.curTargetSpeed = RLConst::Heatseeker::INITIAL_TARGET_SPEED;
                bs.hsInfo.timeSinceHit = 1.5f;
                g_arena->ball->SetState(bs);
            } else if (g_gameMode == 2) {
                // Dropshot: loft a charged Blue ball onto Orange's half (Stage 2 -> 7 tiles!)
                float targetDir = (g_car->team == Team::BLUE) ? 1.0f : -1.0f;
                Vec target = {0.0f, targetDir * 2100.0f, 120.0f};
                Vec delta = target - bs.pos;
                float dist = delta.Length();
                float t = std::clamp(dist / 1700.0f, 0.7f, 1.45f);
                bs.vel = {
                    delta.x / t,
                    delta.y / t,
                    (delta.z - 0.5f * RLConst::GRAVITY_Z * t * t) / t
                };
                bs.angVel = {0, 0, 0};
                bs.dsInfo.yTargetDir = targetDir;
                if (bs.dsInfo.chargeLevel < 2) {
                    bs.dsInfo.chargeLevel = 2;
                    bs.dsInfo.accumulatedHitForce = RLConst::Dropshot::MIN_ABSORBED_FORCE_FOR_CHARGE;
                }
                g_arena->ball->SetState(bs);
            } else {
                float goalY = (cs.pos.y < 0.0f) ? -5120.0f : 5120.0f;
                Vec target = {0.0f, goalY, 320.0f};
                Vec delta = target - bs.pos;
                float dist = delta.Length();
                float t = std::clamp(dist / 2200.0f, 0.5f, 1.5f);
                bs.vel = {
                    delta.x / t,
                    delta.y / t,
                    (delta.z - 0.5f * RLConst::GRAVITY_Z * t * t) / t
                };
                bs.angVel = {0, 0, 0};
                g_arena->ball->SetState(bs);
            }
            break;
        }
        case 5: {
            // Wall-to-Air Dribble / Flip Reset Setup on Right Side Wall
            CarState ncs;
            BallState nbs;
            if (g_gameMode == 2) {
                // Inside Dropshot's hexagonal Core 707 arena heading cleanly toward the right angled hex wall
                ncs.pos = {2650.0f, -520.0f, RLConst::CAR_SPAWN_REST_Z + 1.5f};
                ncs.vel = {1050.0f, 220.0f, 0.0f};
                ncs.rotMat = Angle(std::atan2(220.0f, 1050.0f), 0.0f, 0.0f).ToRotMat();
                ncs.boost = 100.0f;
                ncs.isOnGround = true;

                nbs.pos = {3400.0f, -360.0f, RLConst::BALL_COLLISION_RADIUS_DROPSHOT};
                nbs.vel = {1120.0f, 235.0f, 0.0f};
                nbs.dsInfo.yTargetDir = 1.0f;
            } else {
                ncs.pos = {2400.0f, -600.0f, RLConst::CAR_SPAWN_REST_Z};
                ncs.vel = {1050.0f, 220.0f, 0.0f};
                ncs.rotMat = Angle(std::atan2(220.0f, 1050.0f), 0.0f, 0.0f).ToRotMat();
                ncs.boost = 100.0f;
                ncs.isOnGround = true;

                nbs.pos = {3150.0f, -440.0f, g_arena->GetMutatorConfig().ballRadius};
                nbs.vel = {1120.0f, 235.0f, 0.0f};
                if (g_gameMode == 1) {
                    nbs.hsInfo.yTargetDir = 0.0f;
                    nbs.hsInfo.curTargetSpeed = RLConst::Heatseeker::INITIAL_TARGET_SPEED;
                }
            }
            nbs.angVel = {0, 0, 0};
            nbs.isExploded = false;
            g_car->SetState(ncs);
            g_arena->ball->SetState(nbs);
            break;
        }
        case 6: {
            // Aerial Redirect / High Center Pass Setup
            CarState ncs;
            ncs.pos = {0.0f, -2400.0f, RLConst::CAR_SPAWN_REST_Z + (g_gameMode == 2 ? 1.5f : 0.0f)};
            ncs.vel = {0.0f, 900.0f, 0.0f};
            ncs.rotMat = Angle(static_cast<float>(M_PI) * 0.5f, 0.0f, 0.0f).ToRotMat();
            ncs.boost = 100.0f;
            ncs.isOnGround = true;
            g_car->SetState(ncs);

            BallState nbs;
            nbs.pos = {-1200.0f, 800.0f, 350.0f};
            nbs.vel = {700.0f, -200.0f, 880.0f};
            nbs.angVel = {0, 0, 0};
            nbs.isExploded = false;
            if (g_gameMode == 1) {
                nbs.hsInfo.yTargetDir = 0.0f;
                nbs.hsInfo.curTargetSpeed = RLConst::Heatseeker::INITIAL_TARGET_SPEED;
            }
            g_arena->ball->SetState(nbs);
            break;
        }
        case 7: {
            // Take Possession: place ball softly in front of car
            bs.pos = cs.pos + fwd2D * 220.0f;
            bs.pos.z = std::max(cs.pos.z + 80.0f, g_arena->GetMutatorConfig().ballRadius);
            bs.vel = cs.vel * 0.85f;
            bs.angVel = {0, 0, 0};
            if (g_gameMode == 1) {
                bs.hsInfo.yTargetDir = 0.0f;
                bs.hsInfo.curTargetSpeed = RLConst::Heatseeker::INITIAL_TARGET_SPEED;
                bs.hsInfo.timeSinceHit = 0.0f;
            } else if (g_gameMode == 2) {
                bs.dsInfo.yTargetDir = (g_car->team == Team::BLUE) ? 1.0f : -1.0f;
            }
            g_arena->ball->SetState(bs);
            break;
        }
        default:
            break;
    }

    SyncStateBuffer();
}

EXPORT_FN float* sim_get_state_ptr() {
    return g_stateBuf;
}

EXPORT_FN int sim_get_state_floats() {
    return STATE_FLOATS;
}

EXPORT_FN int sim_get_arena_vert_count() {
    return static_cast<int>(g_arenaMesh.verticesUU.size() / 3);
}

EXPORT_FN const float* sim_get_arena_verts_ptr() {
    return g_arenaMesh.verticesUU.data();
}

EXPORT_FN int sim_get_arena_index_count() {
    return static_cast<int>(g_arenaMesh.indices.size());
}

EXPORT_FN const uint32_t* sim_get_arena_indices_ptr() {
    return g_arenaMesh.indices.data();
}

EXPORT_FN const uint8_t* sim_get_arena_tags_ptr() {
    return g_arenaMesh.surfaceTags.data();
}

// --- Dropshot Arena Mesh & 140-Tile Exports ---

EXPORT_FN int sim_get_dropshot_arena_vert_count() {
    return static_cast<int>(g_dropshotArenaMesh.verticesUU.size() / 3);
}

EXPORT_FN const float* sim_get_dropshot_arena_verts_ptr() {
    return g_dropshotArenaMesh.verticesUU.data();
}

EXPORT_FN int sim_get_dropshot_arena_index_count() {
    return static_cast<int>(g_dropshotArenaMesh.indices.size());
}

EXPORT_FN const uint32_t* sim_get_dropshot_arena_indices_ptr() {
    return g_dropshotArenaMesh.indices.data();
}

EXPORT_FN const uint8_t* sim_get_dropshot_arena_tags_ptr() {
    return g_dropshotArenaMesh.surfaceTags.data();
}

EXPORT_FN const float* sim_get_dropshot_tile_positions_ptr() {
    return g_dropshotTilePosBuf;
}

EXPORT_FN const uint8_t* sim_get_dropshot_tiles_ptr() {
    return g_dropshotTileStateBuf;
}
