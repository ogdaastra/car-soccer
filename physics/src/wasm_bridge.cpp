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

constexpr int STATE_FLOATS = 272;
constexpr int NUM_BOOST_PADS = 34;

Arena* g_arena = nullptr;
Car* g_car = nullptr;
CarSoccer::ArenaMeshData g_arenaMesh;
float g_stateBuf[STATE_FLOATS] = {};

bool g_infiniteBoost = true;
int g_carBodyIndex = 0; // 0=Octane, 1=Dominus, 2=Plank, 3=Breakout, 4=Hybrid, 5=Merc
float g_dodgeDeadzone = 0.5f;
float g_steerSensitivity = 1.0f;
float g_aerialSensitivity = 1.0f;
bool g_airPitchSafety = false;
int g_goalScoredTeam = -1;
float g_goalSpeedKmh = 0.0f;
int g_postGoalTicks = 0;
uint64_t g_lastBallHitTick = 0;
Vec g_lastBallHitExtraVel = {0, 0, 0};
Vec g_lastBallHitRelPos = {0, 0, 0};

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
        default: return CAR_CONFIG_OCTANE;
    }
}

void SyncStateBuffer() {
    if (!g_arena || !g_car) return;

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

    // Track ball hits
    if (cs.ballHitInfo.isValid && cs.ballHitInfo.tickCountWhenHit > g_lastBallHitTick) {
        g_lastBallHitTick = cs.ballHitInfo.tickCountWhenHit;
        g_lastBallHitExtraVel = cs.ballHitInfo.extraHitVel;
        g_lastBallHitRelPos = cs.ballHitInfo.relativePosOnBall;
    }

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
    g_stateBuf[108] = static_cast<float>(g_carBodyIndex);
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

    // 248..255: extended contact & VFX telemetry
    g_stateBuf[248] = cs.worldContact.hasContact ? 1.0f : 0.0f;
    g_stateBuf[249] = cs.worldContact.contactNormal.x;
    g_stateBuf[250] = cs.worldContact.contactNormal.y;
    g_stateBuf[251] = cs.worldContact.contactNormal.z;
    g_stateBuf[252] = g_lastBallHitRelPos.x;
    g_stateBuf[253] = g_lastBallHitRelPos.y;
    g_stateBuf[254] = g_lastBallHitRelPos.z;
    g_stateBuf[255] = cs.supersonicTime;

    // 256..271: ball explode, goal explosion shockwave, post-goal slow-mo, wheel ground normal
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
    g_stateBuf[269] = 0.0f;
    g_stateBuf[270] = 0.0f;
    g_stateBuf[271] = 0.0f;
}

void SpawnAtKickoff(int preset) {
    if (!g_arena || !g_car) return;

    // Kickoff presets (Blue side):
    // 0: Far back center (0, -4608, yaw=pi/2)
    // 1: Back left (-256, -3840, yaw=pi/2)
    // 2: Back right (256, -3840, yaw=pi/2)
    // 3: Diagonal left (-2048, -2560, yaw=pi/4)
    // 4: Diagonal right (2048, -2560, yaw=3*pi/4)
    // 5: Free Play midfield practice (0, -1800, yaw=pi/2)
    CarState cs;
    cs.boost = g_infiniteBoost ? 100.0f : RLConst::BOOST_SPAWN_AMOUNT;
    cs.isOnGround = true;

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

    g_car->SetState(cs);
    g_car->controls = CarControls();

    BallState bs;
    bs.pos = {0.0f, 0.0f, RLConst::BALL_REST_Z};
    bs.vel = {0.0f, 0.0f, 0.0f};
    bs.angVel = {0.0f, 0.0f, 0.0f};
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

    // Settle 2 ticks so suspension rays initialize cleanly
    g_arena->Step(2);
    if (g_infiniteBoost) {
        g_car->_internalState.boost = 100.0f;
    }
    SyncStateBuffer();
}

} // namespace

EXPORT_FN int sim_init() {
    if (g_arena) {
        delete g_arena;
        g_arena = nullptr;
        g_car = nullptr;
    }

    if (RocketSim::GetStage() == RocketSimStage::UNINITIALIZED) {
        g_arenaMesh = CarSoccer::BuildSoccarArenaMesh();
        auto cmf = CarSoccer::BuildSoccarCMFBuffer(g_arenaMesh);

        std::map<GameMode, std::vector<FileData>> meshMap;
        meshMap[GameMode::SOCCAR].push_back(std::move(cmf));
        RocketSim::InitFromMem(meshMap, true);
    }

    ArenaConfig arenaCfg;
    arenaCfg.noBallRot = false; // Exact Rocket League rotating ball rigid body
    g_arena = Arena::Create(GameMode::SOCCAR, arenaCfg, 120.0f);
    CarConfig cfg = GetCarConfigByIndex(g_carBodyIndex);
    cfg.dodgeDeadzone = g_dodgeDeadzone;
    cfg.steeringSensitivity = g_steerSensitivity;
    cfg.airControlSensitivity = g_aerialSensitivity;
    g_car = g_arena->AddCar(Team::BLUE, cfg);

    // Start in Free Play midfield position facing the ball
    SpawnAtKickoff(5);
    return 1;
}

EXPORT_FN void sim_set_controls(
    float throttle, float steer,
    float pitch, float yaw, float roll,
    int jump, int boost, int handbrake
) {
    if (!g_car) return;
    g_car->controls.throttle = throttle;
    g_car->controls.steer = steer;
    g_car->controls.pitch = pitch;
    g_car->controls.yaw = yaw;
    g_car->controls.roll = roll;
    g_car->controls.jump = jump != 0;
    g_car->controls.boost = boost != 0;
    g_car->controls.handbrake = handbrake != 0;
    g_car->controls.airPitchSafety = g_airPitchSafety;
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
    }
}

EXPORT_FN void sim_step(int ticks) {
    if (!g_arena || !g_car || ticks <= 0) return;

    for (int i = 0; i < ticks; ++i) {
        if (g_infiniteBoost) {
            g_car->_internalState.boost = 100.0f;
        }

        g_arena->Step(1);

        if (g_infiniteBoost) {
            g_car->_internalState.boost = 100.0f;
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
    if (g_car && g_infiniteBoost) {
        g_car->_internalState.boost = 100.0f;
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
    if (bodyIndex < 0 || bodyIndex > 5) return;
    g_carBodyIndex = bodyIndex;
    if (!g_arena || !g_car) return;

    CarState prevState = g_car->GetState();
    CarControls prevControls = g_car->controls;
    g_arena->RemoveCar(g_car->id);

    CarConfig cfg = GetCarConfigByIndex(g_carBodyIndex);
    cfg.dodgeDeadzone = g_dodgeDeadzone;
    cfg.steeringSensitivity = g_steerSensitivity;
    cfg.airControlSensitivity = g_aerialSensitivity;
    g_car = g_arena->AddCar(Team::BLUE, cfg);
    // Keep car in place (lift slightly so new suspension settles smoothly)
    prevState.pos.z = std::max(prevState.pos.z, 22.0f);
    g_car->SetState(prevState);
    g_car->controls = prevControls;
    SyncStateBuffer();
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
        bs.pos = {0.0f, 0.0f, RLConst::BALL_REST_Z};
        bs.vel = {0.0f, 0.0f, 0.0f};
        bs.angVel = {0.0f, 0.0f, 0.0f};
    }

    switch (actionId) {
        case 1: {
            // Start Dribble: place ball gently on top of car hood moving with car
            bs.pos = cs.pos + fwd2D * 14.0f + Vec(0.0f, 0.0f, 134.0f);
            bs.vel = cs.vel + Vec(0.0f, 0.0f, 25.0f);
            bs.angVel = {0, 0, 0};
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
            // Defend Shot: fire shot toward nearest goal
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
            break;
        }
        case 5: {
            // Wall-to-Air Dribble / Flip Reset Setup on Right Side Wall
            CarState ncs;
            ncs.pos = {2400.0f, -600.0f, RLConst::CAR_SPAWN_REST_Z};
            ncs.vel = {1050.0f, 220.0f, 0.0f};
            ncs.rotMat = Angle(std::atan2(220.0f, 1050.0f), 0.0f, 0.0f).ToRotMat();
            ncs.boost = 100.0f;
            ncs.isOnGround = true;
            g_car->SetState(ncs);

            BallState nbs;
            nbs.pos = {3150.0f, -440.0f, RLConst::BALL_REST_Z};
            nbs.vel = {1120.0f, 235.0f, 0.0f};
            nbs.angVel = {0, 0, 0};
            nbs.isExploded = false;
            g_arena->ball->SetState(nbs);
            break;
        }
        case 6: {
            // Aerial Redirect / High Center Pass Setup
            CarState ncs;
            ncs.pos = {0.0f, -2400.0f, RLConst::CAR_SPAWN_REST_Z};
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
            g_arena->ball->SetState(nbs);
            break;
        }
        case 7: {
            // Take Possession: place ball softly in front of car
            bs.pos = cs.pos + fwd2D * 220.0f;
            bs.pos.z = std::max(cs.pos.z + 80.0f, RLConst::BALL_REST_Z);
            bs.vel = cs.vel * 0.85f;
            bs.angVel = {0, 0, 0};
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
