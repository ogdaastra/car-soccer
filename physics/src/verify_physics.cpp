#include "SoccarArenaMesh.h"
#include "../rocketsim/src/RocketSim.h"

#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <map>
#include <vector>

using namespace RocketSim;

static int failures = 0;

static void check(bool cond, const char* name, float got, float expected) {
    if (cond) {
        std::printf("[PASS] %-44s got=%.3f (expected ~%.3f)\n", name, got, expected);
    } else {
        std::printf("[FAIL] %-44s got=%.3f (expected ~%.3f)\n", name, got, expected);
        failures++;
    }
}

int main() {
    auto mesh = CarSoccer::BuildSoccarArenaMesh();
    auto cmf = CarSoccer::BuildSoccarCMFBuffer(mesh);
    std::printf("Soccar mesh: %zu verts, %zu tris, CMF %zu bytes\n",
        mesh.verticesUU.size() / 3, mesh.indices.size() / 3, cmf.size());

    std::map<GameMode, std::vector<FileData>> meshMap;
    meshMap[GameMode::SOCCAR].push_back(cmf);
    RocketSim::InitFromMem(meshMap, true);

    Arena* arena = Arena::Create(GameMode::SOCCAR, {}, 120.0f);
    Car* car = arena->AddCar(Team::BLUE, CAR_CONFIG_OCTANE);

    // 1. Ball rest height & bounce restitution = 0.60
    {
        BallState bs;
        bs.pos = {0, 0, 1000};
        bs.vel = {0, 0, -1}; // Non-zero vel wakes ball from kickoff sleep
        arena->ball->SetState(bs);

        float preImpactVz = 0;
        float postImpactVz = 0;
        for (int i = 0; i < 600; ++i) {
            float prevVz = arena->ball->GetState().vel.z;
            arena->Step(1);
            float curVz = arena->ball->GetState().vel.z;
            if (prevVz < -500 && curVz > 100 && postImpactVz == 0) {
                preImpactVz = prevVz;
                postImpactVz = curVz;
            }
        }
        float restitution = postImpactVz / (-preImpactVz);
        check(std::fabs(restitution - 0.60f) < 0.01f, "Ball bounce restitution (e=0.60)", restitution, 0.60f);

        // Let ball settle on floor
        bs.pos = {0, 0, 120};
        bs.vel = {0, 0, -1};
        arena->ball->SetState(bs);
        arena->Step(360);
        float restZ = arena->ball->GetState().pos.z;
        check(std::fabs(restZ - 93.15f) < 0.5f, "Ball resting Z height", restZ, 93.15f);
    }

    // 2. Octane rest height & 4-wheel ground contact
    {
        CarState cs;
        cs.pos = {0, -2000, 30};
        cs.rotMat = Angle(M_PI / 2, 0, 0).ToRotMat();
        car->SetState(cs);
        car->controls = CarControls();
        arena->Step(120);
        CarState st = car->GetState();
        check(std::fabs(st.pos.z - 17.01f) < 0.5f, "Octane resting Z height", st.pos.z, 17.01f);
        int wc = st.wheelsWithContact[0] + st.wheelsWithContact[1] + st.wheelsWithContact[2] + st.wheelsWithContact[3];
        check(wc == 4 && st.isOnGround, "Octane 4-wheel ground contact", (float)wc, 4.0f);
    }

    // 3. Throttle top speed = 1410 UU/s (no boost)
    {
        CarState cs;
        cs.pos = {0, -3500, 17.01f};
        cs.rotMat = Angle(M_PI / 2, 0, 0).ToRotMat();
        car->SetState(cs);
        car->controls = CarControls();
        car->controls.throttle = 1.0f;
        arena->Step(480); // 4 seconds
        float spd = car->GetState().vel.Length();
        check(std::fabs(spd - 1410.0f) < 10.0f, "Throttle max speed (no boost)", spd, 1410.0f);
    }

    // 4. Boost top speed = 2300 UU/s & Supersonic >= 2200 UU/s
    {
        CarState cs;
        cs.pos = {0, -3500, 17.01f};
        cs.rotMat = Angle(M_PI / 2, 0, 0).ToRotMat();
        cs.boost = 100.0f;
        car->SetState(cs);
        car->controls = CarControls();
        car->controls.throttle = 1.0f;
        car->controls.boost = true;
        arena->Step(360); // 3 seconds
        CarState st = car->GetState();
        float spd = st.vel.Length();
        // Exact RL end-of-tick RB-state read-back caps linear velocity cleanly at 2300.0 UU/s
        check(std::fabs(spd - 2300.0f) < 1.0f, "Boost end-of-tick vel cap (2300 UU/s)", spd, 2300.0f);
        check(st.isSupersonic, "Supersonic active at 2300 UU/s", st.isSupersonic ? 1.f : 0.f, 1.f);
        // Releasing boost keeps velocity capped cleanly at <= 2300.0 UU/s
        car->controls.boost = false;
        arena->Step(1);
        float cappedSpd = car->GetState().vel.Length();
        check(cappedSpd <= 2300.5f && cappedSpd >= 2290.0f, "Tick-start velocity cap (2300 UU/s)", cappedSpd, 2300.0f);
    }

    // 5. Exact RL single full-hold jump (~232 UU) & double jump (~488 UU)
    {
        CarState cs;
        cs.pos = {0, -2000, 17.01f};
        cs.rotMat = Angle(M_PI / 2, 0, 0).ToRotMat();
        car->SetState(cs);
        car->controls = CarControls();
        arena->Step(10); // settle
        float maxSingleZ = 0;
        for (int i = 0; i < 150; ++i) {
            car->controls.jump = (i < 24); // hold 0.2s
            arena->Step(1);
            maxSingleZ = std::max(maxSingleZ, car->GetState().pos.z);
        }
        check(std::fabs(maxSingleZ - 231.6f) < 5.0f, "Single full-hold jump peak Z", maxSingleZ, 231.6f);

        // Double jump
        car->SetState(cs);
        car->controls = CarControls();
        arena->Step(10);
        float maxDoubleZ = 0;
        for (int i = 0; i < 220; ++i) {
            if (i < 24) car->controls.jump = true;
            else if (i == 24) car->controls.jump = false;
            else if (i == 25) car->controls.jump = true;
            else car->controls.jump = false;
            arena->Step(1);
            maxDoubleZ = std::max(maxDoubleZ, car->GetState().pos.z);
        }
        check(std::fabs(maxDoubleZ - 488.0f) < 10.0f, "Double jump peak Z", maxDoubleZ, 488.0f);
    }

    // 6. Forward dodge impulse (+500 UU/s)
    {
        CarState cs;
        cs.pos = {0, -2000, 17.01f};
        cs.rotMat = Angle(M_PI / 2, 0, 0).ToRotMat();
        car->SetState(cs);
        car->controls = CarControls();
        arena->Step(10);
        car->controls.jump = true;
        arena->Step(8);
        car->controls.jump = false;
        arena->Step(2);
        float vyBefore = car->GetState().vel.y;
        car->controls.jump = true;
        car->controls.pitch = -1.0f; // Forward dodge
        arena->Step(1);
        float vyAfter = car->GetState().vel.y;
        check(std::fabs((vyAfter - vyBefore) - 500.0f) < 15.0f, "Forward dodge initial impulse", vyAfter - vyBefore, 500.0f);
    }

    // 7. Wall driving up right side ramp (R=256) -> wall -> ceiling ramp (R=512) -> ceiling drop with infinite flip
    {
        CarState cs;
        cs.pos = {2500, 0, 17.01f};
        cs.rotMat = Angle(0, 0, 0).ToRotMat(); // facing +X toward right wall
        cs.boost = 100.0f;
        car->SetState(cs);
        car->controls = CarControls();
        car->controls.throttle = 1.0f;
        car->controls.boost = true;
        for (int i = 0; i < 240; ++i) {
            car->_internalState.boost = 100.0f;
            arena->Step(1);
        }
        CarState wallSt = car->GetState();
        check(wallSt.pos.z > 1100.0f && wallSt.pos.x > 4060.0f && wallSt.isOnGround, "Drive smoothly up side wall ramp", wallSt.pos.z, 1223.0f);

        for (int i = 0; i < 120; ++i) {
            car->_internalState.boost = 100.0f;
            arena->Step(1);
        }
        CarState ceilDrop = car->GetState();
        check(!ceilDrop.isOnGround && ceilDrop.HasFlipReset(), "Ceiling drop preserves infinite flip", ceilDrop.HasFlipReset() ? 1.f : 0.f, 1.f);
    }

    // 8. Car-Ball hit produces Rocket League extra impulse (~1870 UU/s for 1400 UU/s straight hit)
    {
        BallState bs;
        bs.pos = {0, 0, 93.15f};
        bs.vel = {0, 0, 0};
        arena->ball->SetState(bs);

        CarState cs;
        cs.pos = {0, -400, 17.01f};
        cs.vel = {0, 1400, 0};
        cs.rotMat = Angle(M_PI / 2, 0, 0).ToRotMat();
        car->SetState(cs);
        car->controls = CarControls();
        car->controls.throttle = 1.0f;
        arena->Step(60);
        float ballSpd = arena->ball->GetState().vel.Length();
        check(ballSpd > 1750.0f && ballSpd < 2100.0f, "Car->Ball hit extra impulse speed", ballSpd, 1871.0f);
    }

    // 9. Ball enters Orange goal and triggers IsBallScored()
    {
        BallState bs;
        bs.pos = {0, 4800, 200};
        bs.vel = {0, 2000, 0};
        arena->ball->SetState(bs);
        bool scored = false;
        for (int i = 0; i < 120; ++i) {
            arena->Step(1);
            if (arena->IsBallScored()) {
                scored = true;
                break;
            }
        }
        check(scored, "Ball scores cleanly inside Orange goal", scored ? 1.f : 0.f, 1.f);
    }

    // 10. Ball stays inside arena when shot hard into 45-degree corner
    {
        BallState bs;
        bs.pos = {2500, -3500, 400};
        bs.vel = {3000, -3000, 200};
        arena->ball->SetState(bs);
        arena->Step(120);
        Vec p = arena->ball->GetState().pos;
        bool inside = (std::fabs(p.x) < 4200 && std::fabs(p.y) < 5200 && p.z >= 0 && p.z <= 2100);
        check(inside, "High-speed corner shot contained cleanly", p.x, 2000.f);
    }

    // 11. All 6 car hitboxes rest heights
    {
        const CarConfig* cfgs[] = {
            &CAR_CONFIG_OCTANE, &CAR_CONFIG_DOMINUS, &CAR_CONFIG_PLANK,
            &CAR_CONFIG_BREAKOUT, &CAR_CONFIG_HYBRID, &CAR_CONFIG_MERC
        };
        const char* names[] = {"Octane", "Dominus", "Plank", "Breakout", "Hybrid", "Merc"};
        const float expectedZ[] = {17.01f, 17.05f, 18.65f, 18.33f, 17.01f, 18.78f};
        for (int k = 0; k < 6; ++k) {
            Arena* a2 = Arena::Create(GameMode::SOCCAR, {}, 120.0f);
            Car* c2 = a2->AddCar(Team::BLUE, *cfgs[k]);
            CarState cs;
            cs.pos = {0, -1000, 30};
            cs.rotMat = Angle(M_PI / 2, 0, 0).ToRotMat();
            c2->SetState(cs);
            a2->Step(120);
            float z = c2->GetState().pos.z;
            char label[64];
            std::snprintf(label, sizeof(label), "%s hitbox resting Z", names[k]);
            check(std::fabs(z - expectedZ[k]) < 0.7f, label, z, expectedZ[k]);
            delete a2;
        }
    }

    // 12. Dodge torque begins immediately on trigger tick (not 1 tick late!)
    {
        CarState cs;
        cs.pos = {0, 0, 600};
        cs.rotMat = Angle(M_PI / 2, 0, 0).ToRotMat();
        cs.isOnGround = false;
        cs.hasJumped = true;
        cs.airTimeSinceJump = 0.2f;
        car->SetState(cs);
        car->controls = CarControls();
        arena->Step(1);
        car->controls.jump = true;
        car->controls.pitch = -1.0f; // Forward dodge
        arena->Step(1);
        CarState st = car->GetState();
        float angSpeed = st.angVel.Length();
        check(st.isFlipping && angSpeed > 1.2f, "Dodge torque fires on exact trigger tick", angSpeed, 1.87f);
    }

    // 13. Early flip cancel works at 0.05s (>= 0.041s, previously broken at 0.41s in v2.2.1)
    {
        // Uncancelled front flip pitch rate after 0.30s
        auto runFlip = [&](bool cancel) -> float {
            CarState cs;
            cs.pos = {0, 0, 800};
            cs.rotMat = Angle(0, 0, 0).ToRotMat(); // facing +X, pitch axis is +Y
            cs.isOnGround = false;
            cs.hasJumped = true;
            cs.airTimeSinceJump = 0.2f;
            car->SetState(cs);
            car->controls = CarControls();
            arena->Step(1);
            car->controls.jump = true;
            car->controls.pitch = -1.0f;
            arena->Step(1);
            car->controls.jump = false;
            for (int t = 0; t < 45; ++t) {
                car->controls.pitch = (cancel && t >= 6) ? 1.0f : 0.0f;
                arena->Step(1);
            }
            return car->GetState().angVel.y;
        };
        float uncancelledPitchRate = runFlip(false);
        float cancelledPitchRate = runFlip(true);
        check(std::fabs(uncancelledPitchRate - 5.5f) < 0.05f,
              "Uncancelled flip caps cleanly at 5.5 rad/s", uncancelledPitchRate, 5.5f);
        check(std::fabs(cancelledPitchRate) < std::fabs(uncancelledPitchRate) * 0.45f,
              "Early flip cancel suppresses pitch torque", cancelledPitchRate, 2.0f);
    }

    // 14. Air boost acceleration = 1058.33 UU/s^2 (boost 991.67 + air throttle 66.67, NO double-count with W)
    {
        auto measureAirBoostDv = [&](float throttle) -> float {
            CarState cs;
            cs.pos = {0, 0, 900};
            cs.vel = {0, 0, 0};
            cs.rotMat = Angle(0, 0, 0).ToRotMat(); // +X forward
            cs.isOnGround = false;
            cs.boost = 100.0f;
            car->SetState(cs);
            car->controls = CarControls();
            arena->Step(1);
            car->controls.boost = true;
            car->controls.throttle = throttle;
            arena->Step(12); // 0.10 s
            return car->GetState().vel.x;
        };
        float dvBoostOnly = measureAirBoostDv(0.0f);
        float dvBoostAndW = measureAirBoostDv(1.0f);
        // 12 ticks: tick 0 sets isBoosting (991.67 + 0), ticks 1..11 apply 991.67 + 66.67 => ~105.28 UU/s
        check(std::fabs(dvBoostAndW - dvBoostOnly) < 1.0f, "Air boost + W does not double-count air throttle", dvBoostAndW - dvBoostOnly, 0.0f);
        check(dvBoostOnly > 100.0f && dvBoostOnly < 110.0f, "Air boost 0.1s delta-V (~105.3 UU/s)", dvBoostOnly, 105.3f);
    }

    // 15. Exact boost consumption: first tick free, then 33.3 boost/sec
    {
        CarState cs;
        cs.pos = {500, -2000, 17.01f};
        cs.rotMat = Angle(M_PI / 2, 0, 0).ToRotMat();
        cs.boost = 100.0f;
        car->SetState(cs);
        car->controls = CarControls();
        arena->Step(2);
        car->controls.boost = true;
        arena->Step(1); // first tick free!
        float after1 = car->GetState().boost;
        check(std::fabs(after1 - 100.0f) < 0.05f, "First boost tick is free (exact RL)", after1, 100.0f);
        arena->Step(120); // 1.0s more -> 100 - 33.3 = 66.7
        float after1s = car->GetState().boost;
        check(std::fabs(after1s - 66.7f) < 0.3f, "Boost consumes 33.3/s after first tick", after1s, 66.7f);
    }

    // 16. Per-body Ackermann steering curves (Octane 30.57 deg > Dominus 29.92 deg at v=0)
    {
        Arena* aOct = Arena::Create(GameMode::SOCCAR, {}, 120.0f);
        Arena* aDom = Arena::Create(GameMode::SOCCAR, {}, 120.0f);
        Car* cOct = aOct->AddCar(Team::BLUE, CAR_CONFIG_OCTANE);
        Car* cDom = aDom->AddCar(Team::BLUE, CAR_CONFIG_DOMINUS);
        CarState cs;
        cs.pos = {0, -1000, 17.05f};
        cs.rotMat = Angle(M_PI / 2, 0, 0).ToRotMat();
        cOct->SetState(cs);
        cDom->SetState(cs);
        cOct->controls.steer = 1.0f;
        cDom->controls.steer = 1.0f;
        aOct->Step(2);
        aDom->Step(2);
        float octDeg = cOct->_bulletVehicle.m_wheelInfo[0].m_steerAngle * (180.0f / static_cast<float>(M_PI));
        float domDeg = cDom->_bulletVehicle.m_wheelInfo[0].m_steerAngle * (180.0f / static_cast<float>(M_PI));
        check(std::fabs(octDeg - 30.5705f) < 0.02f, "Octane Ackermann steer angle at v=0 (deg)", octDeg, 30.5705f);
        check(std::fabs(domDeg - 29.9238f) < 0.02f, "Dominus Ackermann steer angle at v=0 (deg)", domDeg, 29.9238f);
        delete aOct;
        delete aDom;
    }

    // 17. Supersonic grace period (stays supersonic at 2150 UU/s for < 1.0s, drops immediately at 2050 UU/s)
    {
        CarState cs;
        cs.pos = {0, -2000, 500};
        cs.vel = {0, 2250, 0};
        cs.rotMat = Angle(M_PI / 2, 0, 0).ToRotMat();
        cs.isOnGround = false;
        car->SetState(cs);
        car->controls = CarControls();
        arena->Step(1);
        bool ssStart = car->GetState().isSupersonic;
        cs = car->GetState();
        cs.vel = {0, 2150, 0};
        car->SetState(cs);
        arena->Step(30); // 0.25s below 2200 but above 2100
        bool ssMaintained = car->GetState().isSupersonic;
        cs = car->GetState();
        cs.vel = {0, 2050, 0};
        car->SetState(cs);
        arena->Step(1);
        bool ssDropped = !car->GetState().isSupersonic;
        check(ssStart && ssMaintained && ssDropped, "Supersonic 1.0s grace period (2200/2100 UU/s)", (ssStart && ssMaintained && ssDropped) ? 1.f : 0.f, 1.f);
    }

    // 18. Exact Stall mechanic (air-roll right + yaw left + jump -> zero dodge torque, zero horiz impulse)
    {
        CarState cs;
        cs.pos = {0, 0, 700};
        cs.vel = {0, 0, -200};
        cs.rotMat = Angle(M_PI / 2, 0, 0).ToRotMat();
        cs.isOnGround = false;
        cs.hasJumped = true;
        cs.airTimeSinceJump = 0.3f;
        car->SetState(cs);
        car->controls = CarControls();
        arena->Step(1);
        float vxBefore = car->GetState().vel.x;
        float vyBefore = car->GetState().vel.y;
        car->controls.jump = true;
        car->controls.yaw = -1.0f;
        car->controls.roll = 1.0f;
        arena->Step(1);
        CarState st = car->GetState();
        float horizDelta = std::hypot(st.vel.x - vxBefore, st.vel.y - vyBefore);
        check(st.hasFlipped && st.flipRelTorque.IsZero() && horizDelta < 5.0f,
              "Stall mechanic (zero torque + zero horiz vel)", horizDelta, 0.0f);
    }

    // 19. Flip reset on underside of airborne ball via exact analytical RaySphere
    {
        BallState bs;
        bs.pos = {0, 0, 700};
        bs.vel = {0, 0, 0};
        arena->ball->SetState(bs);

        CarState cs;
        // Car upside-down directly under the ball, wheels facing +Z into the ball bottom (z = 700 - 91.25 = 608.75)
        cs.pos = {0, 0, 588.0f};
        cs.vel = {0, 0, 120.0f};
        cs.rotMat = Angle(0, 0, static_cast<float>(M_PI)).ToRotMat(); // rolled 180 deg so car up = -Z, wheels point +Z!
        cs.isOnGround = false;
        cs.hasJumped = true;
        cs.hasFlipped = true;
        cs.airTimeSinceJump = 0.8f;
        car->SetState(cs);
        car->controls = CarControls();
        bool gotReset = false;
        for (int t = 0; t < 20; ++t) {
            arena->Step(1);
            if (car->GetState().isOnGround || car->GetState().HasFlipReset()) {
                gotReset = true;
                break;
            }
        }
        check(gotReset, "Flip reset on airborne ball (RaySphere)", gotReset ? 1.f : 0.f, 1.f);
    }

    // 20. Exact goal line threshold (5124.2373 + 91.25 = 5215.49 UU)
    {
        BallState bs;
        bs.pos = {0, 5210.0f, 200};
        bs.vel = {0, 0, 0};
        arena->ball->SetState(bs);
        bool notYet = !arena->IsBallScored();
        bs.pos = {0, 5218.0f, 200};
        arena->ball->SetState(bs);
        bool nowScored = arena->IsBallScored();
        check(notYet && nowScored, "Exact goal threshold (5215.49 UU)", (notYet && nowScored) ? 1.f : 0.f, 1.f);
    }

    // 21 & 22. Stationary boost (throttle=0 and throttle=-1) matches full throttle+boost on ground (Car_TA.SetVehicleInput Patch 57)
    {
        auto measureStandstillBoost = [&](float throttleIn) -> float {
            CarState cs;
            cs.pos = {500, -2500, 17.01f};
            cs.vel = {0, 0, 0};
            cs.rotMat = Angle(M_PI / 2, 0, 0).ToRotMat();
            cs.boost = 100.0f;
            car->SetState(cs);
            car->controls = CarControls();
            arena->Step(10); // fully stationary (< STOPPING_FORWARD_VEL)
            car->controls.throttle = throttleIn;
            car->controls.boost = true;
            arena->Step(60); // 0.50 s
            return car->GetState().vel.y;
        };
        float vyFull = measureStandstillBoost(1.0f);
        float vyZero = measureStandstillBoost(0.0f);
        float vyRev = measureStandstillBoost(-1.0f);
        check(vyZero > 1000.0f && std::fabs(vyZero - vyFull) < 2.0f,
              "Stationary boost (throttle=0) matches W+boost", vyZero, vyFull);
        check(vyRev > 1000.0f && std::fabs(vyRev - vyFull) < 2.0f,
              "Ground boost overrides reverse throttle", vyRev, vyFull);
    }

    // 23. Exact Rocket League Speedflip (Musty Speedflip Pack A503-264C-A7EB-D282 + DAR + Sensitivity + AirPitchSafety)
    {
        auto resetMusty = [&](Arena* a, Car* c) {
            CarState cs;
            // Musty Speedflip test distance (~3450 UU to ball center, 2.00s cutoff: straight boost ~2.13s fails, speedflip ~1.97s passes!)
            cs.pos = {0, -3450.0f, RLConst::CAR_SPAWN_REST_Z};
            cs.vel = {0, 0, 0};
            cs.rotMat = Angle(M_PI / 2, 0, 0).ToRotMat();
            cs.boost = 100.0f;
            cs.isOnGround = true;
            c->SetState(cs);
            c->controls = CarControls();
            BallState bs;
            bs.pos = {0, 0, RLConst::BALL_REST_Z};
            bs.vel = {0, 0, 0};
            bs.angVel = {0, 0, 0};
            bs.isExploded = false;
            a->ball->SetState(bs);
            a->goalExplosion = Arena::GoalExplosion();
            a->Step(2);
        };

        // 23a. Baseline straight boost+throttle time to ball (~2.13s, > 2.00s cutoff)
        resetMusty(arena, car);
        int straightTicks = 360;
        for (int t = 0; t < 360; ++t) {
            car->_internalState.boost = 100.0f;
            car->controls = CarControls();
            car->controls.throttle = 1.0f;
            car->controls.boost = true;
            arena->Step(1);
            if (arena->ball->GetState().vel.Length() > 50.0f) {
                straightTicks = t + 1;
                break;
            }
        }
        float straightSec = straightTicks / 120.0f;

        // 23b. Real RL SpeedFlipTrainer Become26Bot (-26 deg diagonal dodge + 5-tick flip cancel + boost)
        resetMusty(arena, car);
        int speedflipTicks = 360;
        constexpr int beforeJump = 59, jumpDuration = 11, cancelSpeed = 5, beforeCancelAdjust = 59, adjustDuration = 16, airRollDuration = 40;
        const float rads = -26.0f * static_cast<float>(M_PI) / 180.0f;
        for (int t = 1; t <= 300; ++t) {
            car->_internalState.boost = 100.0f;
            CarControls ctrl;
            ctrl.throttle = 1.0f;
            ctrl.boost = true;
            if (t <= beforeJump) {
                ctrl.steer = 0.03f;
                ctrl.yaw = ctrl.steer;
            } else if (t <= beforeJump + jumpDuration) {
                ctrl.jump = true;
                ctrl.steer = 1.0f;
                ctrl.yaw = 1.0f;
            } else if (t <= beforeJump + jumpDuration + 1) {
                ctrl.jump = false;
            } else if (t <= beforeJump + jumpDuration + 1 + cancelSpeed) {
                ctrl.jump = true;
                ctrl.steer = std::sin(rads);
                ctrl.yaw = ctrl.steer;
                ctrl.pitch = -std::cos(rads);
            } else if (t <= beforeJump + jumpDuration + 1 + cancelSpeed + beforeCancelAdjust) {
                ctrl.jump = false;
                ctrl.pitch = 1.0f; // full flip cancel!
            } else if (t <= beforeJump + jumpDuration + 1 + cancelSpeed + beforeCancelAdjust + adjustDuration) {
                ctrl.steer = -0.75f;
                ctrl.yaw = -0.75f;
                ctrl.pitch = 0.75f;
            } else if (t <= beforeJump + jumpDuration + 1 + cancelSpeed + beforeCancelAdjust + adjustDuration + airRollDuration) {
                ctrl.roll = -1.0f;
                ctrl.pitch = 1.0f;
            }
            car->controls = ctrl;
            arena->Step(1);
            if (arena->ball->GetState().vel.Length() > 50.0f) {
                speedflipTicks = t;
                break;
            }
        }
        float speedflipSec = speedflipTicks / 120.0f;
        check(straightSec > 2.05f && speedflipSec < 2.00f && speedflipSec < straightSec - 0.12f,
              "Musty Speedflip beats 2.00s pack timer (s)", speedflipSec, 1.97f);

        // 23c. DAR Speedflip (pitch=-1, roll=-1, yaw=0) keeps roll torque (~184) active while flip-cancelling pitch
        {
            CarState cs;
            cs.pos = {0, -2000, 600};
            cs.vel = {0, 1200, 0};
            cs.rotMat = Angle(M_PI / 2, 0, 0).ToRotMat();
            cs.isOnGround = false;
            cs.hasJumped = true;
            cs.airTimeSinceJump = 0.15f;
            cs.boost = 100.0f;
            car->SetState(cs);
            car->controls = CarControls();
            arena->Step(1);
            // Trigger DAR diagonal front-left flip
            car->controls.jump = true;
            car->controls.pitch = -1.0f;
            car->controls.roll = -1.0f;
            car->controls.boost = true;
            arena->Step(1);
            CarState trigSt = car->GetState();
            float rollTorque = trigSt.flipRelTorque.x * RLConst::FLIP_TORQUE_X;
            float pitchTorque = trigSt.flipRelTorque.y * RLConst::FLIP_TORQUE_Y;
            check(std::fabs(rollTorque - 184.0f) < 0.5f && std::fabs(pitchTorque - 158.0f) < 0.5f,
                  "DAR 45deg dodge UE3 rounded torque (184/158)", rollTorque, 184.0f);

            // Cancel pitch after 5 ticks while holding boost; verify nose stays forward (fwd.y > 0.7) while car rolls
            car->controls.jump = false;
            car->controls.roll = 0.0f;
            float minFwdY = 1.0f;
            float maxAbsRollRate = 0.0f;
            for (int t = 0; t < 60; ++t) {
                car->_internalState.boost = 100.0f;
                car->controls.boost = true;
                car->controls.pitch = (t >= 5) ? 1.0f : -1.0f;
                arena->Step(1);
                CarState st = car->GetState();
                minFwdY = std::min(minFwdY, st.rotMat.forward.y);
                float rollRate = std::fabs(st.angVel.Dot(st.rotMat.forward));
                maxAbsRollRate = std::max(maxAbsRollRate, rollRate);
            }
            check(minFwdY > 0.65f && maxAbsRollRate > 4.5f,
                  "DAR speedflip keeps nose forward & rolls", minFwdY, 0.85f);
        }

        // 23d. Pre-sensitivity dodge deadzone (aerialSens=2.0 must NOT trigger dodge on raw |p|+|y|=0.7 < 0.8)
        {
            car->config.dodgeDeadzone = 0.80f;
            car->config.airControlSensitivity = 2.0f;
            CarState cs;
            cs.pos = {0, 0, 700};
            cs.rotMat = Angle(M_PI / 2, 0, 0).ToRotMat();
            cs.isOnGround = false;
            cs.hasJumped = true;
            cs.airTimeSinceJump = 0.2f;
            car->SetState(cs);
            car->controls = CarControls();
            arena->Step(1);
            car->controls.jump = true;
            car->controls.pitch = -0.40f;
            car->controls.yaw = 0.30f; // raw sum = 0.70 < 0.80, even though 2.0x shaped sum = 1.40 >= 0.80!
            arena->Step(1);
            CarState st = car->GetState();
            check(st.hasDoubleJumped && !st.hasFlipped,
                  "Dodge deadzone uses raw pre-sensitivity stick", st.hasDoubleJumped ? 1.f : 0.f, 1.f);
            car->config.dodgeDeadzone = 0.50f;
            car->config.airControlSensitivity = 1.0f;
        }

        // 23e. KBM AirPitchSafety: zeroes air pitch rotation while preserving forward dodge!
        {
            CarState cs;
            cs.pos = {0, 0, 700};
            cs.rotMat = Angle(0, 0, 0).ToRotMat(); // facing +X, pitch axis +Y
            cs.isOnGround = false;
            cs.hasJumped = true;
            cs.airTimeSinceJump = 0.1f;
            car->SetState(cs);
            car->controls = CarControls();
            car->controls.pitch = -1.0f;
            car->controls.airPitchSafety = true;
            arena->Step(10);
            float pitchRateBeforeDodge = std::fabs(car->GetState().angVel.y);
            car->controls.jump = true;
            arena->Step(1);
            CarState afterDodge = car->GetState();
            check(pitchRateBeforeDodge < 0.01f && afterDodge.hasFlipped && afterDodge.isFlipping,
                  "KBM AirPitchSafety suppresses pitch, keeps dodge", pitchRateBeforeDodge, 0.0f);
            car->controls.airPitchSafety = false;
        }
    }

    // 24. Ball rolling: rotMat integrates physically with angVel (noBallRot = false)
    {
        BallState bs;
        bs.pos = {0, 0, RLConst::BALL_REST_Z};
        bs.vel = {0, 400.0f, 0};
        bs.angVel = {0, 0, 0};
        bs.rotMat = RotMat::GetIdentity();
        bs.isExploded = false;
        arena->ball->SetState(bs);
        arena->goalExplosion = Arena::GoalExplosion();
        arena->Step(60); // 0.50 s rolling along +Y
        BallState afterY = arena->ball->GetState();
        float detY = afterY.rotMat.forward.Dot(afterY.rotMat.right.Cross(afterY.rotMat.up));
        check(afterY.rotMat.up.y > 0.65f && std::fabs(afterY.angVel.x + 3.09f) < 0.3f && std::fabs(detY - 1.0f) < 0.01f,
              "Ball physically rolls along +Y (rotMat.up.y)", afterY.rotMat.up.y, 0.711f);

        bs.pos = {0, 0, RLConst::BALL_REST_Z};
        bs.vel = {400.0f, 0, 0};
        bs.angVel = {0, 0, 0};
        bs.rotMat = RotMat::GetIdentity();
        arena->ball->SetState(bs);
        arena->Step(60); // 0.50 s rolling along +X
        BallState afterX = arena->ball->GetState();
        check(afterX.rotMat.up.x > 0.65f && std::fabs(afterX.angVel.y - 3.09f) < 0.3f,
              "Ball physically rolls along +X (rotMat.up.x)", afterX.rotMat.up.x, 0.711f);
    }

    // 25. Ball disappears / explodes on goal entry, disables collision & wheel ray occlusion, reactivates on reset
    {
        BallState bs;
        bs.pos = {0, 4950.0f, 150.0f};
        bs.vel = {0, 2400.0f, 0};
        bs.isExploded = false;
        arena->ball->SetState(bs);
        arena->goalExplosion = Arena::GoalExplosion();

        // Place car safely out of explosion range (> 3000 uu) first
        CarState cs;
        cs.pos = {0, 0, RLConst::CAR_SPAWN_REST_Z};
        cs.rotMat = Angle(M_PI / 2, 0, 0).ToRotMat();
        car->SetState(cs);
        car->controls = CarControls();

        for (int t = 0; t < 40; ++t) arena->Step(1);
        BallState scoredBs = arena->ball->GetState();
        Vec frozenPos = scoredBs.pos;
        arena->Step(30);
        BallState laterBs = arena->ball->GetState();
        bool stayedFrozen = scoredBs.isExploded && laterBs.isExploded &&
            laterBs.vel.Length() < 0.01f && (laterBs.pos - frozenPos).Length() < 0.01f;
        check(stayedFrozen, "Scored ball explodes, zeroes vel & freezes", laterBs.vel.Length(), 0.0f);

        // Drive car directly through exploded ball position: wheels stay on floor & zero deflection
        cs.pos = {0, frozenPos.y - 250.0f, RLConst::CAR_SPAWN_REST_Z};
        cs.vel = {0, 1200.0f, 0};
        cs.rotMat = Angle(M_PI / 2, 0, 0).ToRotMat();
        car->SetState(cs);
        car->controls.throttle = 1.0f;
        arena->Step(45);
        CarState passSt = car->GetState();
        check(passSt.pos.y > frozenPos.y + 100.0f && passSt.isOnGround,
              "Car passes through exploded ball unimpeded", passSt.pos.y - frozenPos.y, 200.0f);

        // Reset ball wakes cleanly and moves normally
        BallState fresh;
        fresh.pos = {0, 0, 300.0f};
        fresh.vel = {0, 500.0f, 0};
        fresh.isExploded = false;
        arena->ball->SetState(fresh);
        arena->goalExplosion = Arena::GoalExplosion();
        arena->Step(30);
        BallState woke = arena->ball->GetState();
        check(!woke.isExploded && woke.pos.y > 100.0f && woke.pos.z < 290.0f,
              "Reset ball reactivates & falls cleanly", woke.pos.y, 125.0f);
    }

    // 26. Exact RL Goal Explosion knockback / throw physics (ExplosionComponent_X)
    {
        // 26a. Moving car at d=500 uu from Orange goal gets blasted back, up, and violently spun
        BallState bs;
        bs.pos = {0, 5190.0f, 150.0f};
        bs.vel = {0, 2400.0f, 0};
        bs.isExploded = false;
        arena->ball->SetState(bs);
        arena->goalExplosion = Arena::GoalExplosion();

        CarState cs;
        cs.pos = {150.0f, 4715.0f, RLConst::CAR_SPAWN_REST_Z};
        cs.vel = {0, 1400.0f, 0};
        cs.rotMat = Angle(M_PI / 2, 0, 0).ToRotMat();
        car->SetState(cs);
        car->controls = CarControls();

        float maxZ = 0.0f;
        float minVy = 9999.0f;
        float maxAng = 0.0f;
        float maxSpd = 0.0f;
        for (int t = 0; t < 45; ++t) {
            arena->Step(1);
            CarState st = car->GetState();
            maxZ = std::max(maxZ, st.pos.z);
            minVy = std::min(minVy, st.vel.y);
            maxAng = std::max(maxAng, st.angVel.Length());
            maxSpd = std::max(maxSpd, st.vel.Length());
        }
        check(minVy < -1500.0f && maxZ > 200.0f && maxAng > 4.0f && maxSpd <= 2310.0f,
              "Goal explosion throws & spins close car (vy)", minVy, -1955.0f);

        // 26b. Distant car at d=3200 uu (> 3000 uu cutoff) is untouched
        bs.pos = {0, 5190.0f, 150.0f};
        bs.vel = {0, 2400.0f, 0};
        bs.isExploded = false;
        arena->ball->SetState(bs);
        arena->goalExplosion = Arena::GoalExplosion();

        cs.pos = {0, 2000.0f, RLConst::CAR_SPAWN_REST_Z}; // ~3215 uu from goal
        cs.vel = {0, 0, 0};
        car->SetState(cs);
        arena->Step(45);
        float distantSpd = car->GetState().vel.Length();
        check(distantSpd < 5.0f, "Goal explosion spares car beyond 3000 UU", distantSpd, 0.0f);
    }

    // 27. AutoFlip recovers upside-down car cleanly at 5.5 rad/s (Patch 4)
    {
        CarState cs;
        cs.pos = {0, -1000, 35.0f};
        cs.vel = {0, 0, 0};
        cs.rotMat = Angle(0, 0, static_cast<float>(M_PI)).ToRotMat(); // upside down on roof
        cs.isOnGround = false;
        car->SetState(cs);
        car->controls = CarControls();
        arena->Step(30); // settle on roof so worldContact triggers
        car->controls.jump = true;
        arena->Step(1);
        car->controls.jump = false;
        float peakRoll = 0.0f;
        for (int t = 0; t < 80; ++t) {
            arena->Step(1);
            peakRoll = std::max(peakRoll, car->GetState().angVel.Length());
        }
        check(peakRoll > 5.0f && car->GetState().rotMat.up.z > 0.7f,
              "AutoFlip flips upside-down car upright", peakRoll, 5.5f);
    }

    // 28. Exact RL IEEE-754 Inverse Inertia Tensor for Octane (matches live RL to 6 digits!)
    {
        btVector3 invI = car->_rigidBody.getInvInertiaDiagLocal();
        // Exact RL live Bullet Octane inverse inertia: 0.0184953 / 0.0104059 / 0.0075624
        check(std::fabs(invI.x() - 0.0184953f) < 1e-5f &&
              std::fabs(invI.y() - 0.0104059f) < 1e-5f &&
              std::fabs(invI.z() - 0.0075624f) < 1e-5f,
              "Octane exact RL IEEE-754 invInertia.x", invI.x(), 0.0184953f);
    }

    // 29. Wavedash (+~500 UU/s burst) + exact 0.30s post-wavedash pitch-lock (GA-5)
    {
        CarState cs;
        cs.pos = {0, -2500, 17.01f};
        cs.vel = {0, 1100.0f, 0};
        cs.rotMat = Angle(M_PI / 2, 0, 0).ToRotMat();
        car->SetState(cs);
        car->controls = CarControls();
        car->controls.throttle = 1.0f;
        arena->Step(5);
        // Short tap jump (2 ticks)
        car->controls.jump = true;
        arena->Step(2);
        car->controls.jump = false;
        // Tilt nose slightly up so back wheels touch first on descent (~100 ticks total flight)
        for (int t = 0; t < 24; ++t) {
            car->controls.pitch = (t < 10) ? 1.0f : 0.0f;
            arena->Step(1);
        }
        car->controls.pitch = 0.0f;
        // Wait until rear wheels touch (< 3 wheels total) then dodge forward!
        bool dashed = false;
        float preDashVy = 0.0f, postDashVy = 0.0f, pitchLockAfter = 0.0f;
        for (int t = 0; t < 110; ++t) {
            CarState s = car->GetState();
            int nBack = (s.wheelsWithContact[2] ? 1 : 0) + (s.wheelsWithContact[3] ? 1 : 0);
            int nAll = (s.wheelsWithContact[0] ? 1 : 0) + (s.wheelsWithContact[1] ? 1 : 0) + nBack;
            if (!dashed && !s.isOnGround && nBack >= 1 && nAll < 3) {
                preDashVy = s.vel.y;
                car->controls.jump = true;
                car->controls.pitch = -1.0f;
                arena->Step(1);
                car->controls.jump = false;
                car->controls.pitch = 0.0f;
                dashed = true;
                arena->Step(12);
                CarState after = car->GetState();
                postDashVy = after.vel.y;
                pitchLockAfter = after.dodgePitchLockTime;
                break;
            }
            arena->Step(1);
        }
        check(dashed && (postDashVy - preDashVy) > 380.0f && pitchLockAfter > 0.15f,
              "Wavedash speed burst & 0.3s pitch-lock (dVy)", postDashVy - preDashVy, 480.0f);
    }

    // 30. Zapdash (Donkey Dash / Sonic Flip): front-wheel landing bounce pops nose up -> instant zero-height dash
    {
        CarState cs;
        cs.pos = {0, -2500, 72.0f};
        cs.vel = {0, 1180.0f, -150.0f};
        cs.rotMat = Angle(M_PI / 2, -0.22f, 0).ToRotMat(); // nose tilted down
        cs.isOnGround = false;
        cs.hasJumped = true;
        car->SetState(cs);
        car->controls = CarControls();
        car->controls.throttle = 1.0f;

        bool saw4Wheels = false;
        bool jumpedOnRebound = false;
        bool zapped = false;
        float vyBefore = 0.0f, vyAfter = 0.0f, zapZ = 999.0f;
        int waitAfterGround = 0;
        for (int t = 0; t < 120; ++t) {
            CarState s = car->GetState();
            int nFront = (s.wheelsWithContact[0] ? 1 : 0) + (s.wheelsWithContact[1] ? 1 : 0);
            int nBack = (s.wheelsWithContact[2] ? 1 : 0) + (s.wheelsWithContact[3] ? 1 : 0);
            if (!saw4Wheels && s.isOnGround) {
                saw4Wheels = true;
                waitAfterGround = 0;
            }
            if (saw4Wheels && !jumpedOnRebound) {
                waitAfterGround++;
                if (waitAfterGround == 1) {
                    // Single-tick jump right as rear touches & front suspension rebounds
                    car->controls.jump = true;
                    arena->Step(1);
                    car->controls.jump = false;
                    jumpedOnRebound = true;
                    continue;
                }
            } else if (jumpedOnRebound && !zapped) {
                // As soon as ONLY front wheels leave ground (< 3 wheels total, back still near/on turf), dodge forward!
                if (!s.isOnGround && s.pos.z < 34.0f) {
                    vyBefore = s.vel.y;
                    zapZ = s.pos.z;
                    car->controls.jump = true;
                    car->controls.pitch = -1.0f;
                    arena->Step(1);
                    car->controls.jump = false;
                    car->controls.pitch = 0.0f;
                    zapped = true;
                    arena->Step(6);
                    vyAfter = car->GetState().vel.y;
                    break;
                }
            }
            arena->Step(1);
        }
        check(zapped && (vyAfter - vyBefore) > 400.0f && zapZ < 34.0f,
              "Zapdash (Donkey Dash) zero-height burst (dVy)", vyAfter - vyBefore, 490.0f);
    }

    // 31. Walldash & Chain Walldash: world-XY dodge impulse slams car straight back onto vertical side wall
    {
        CarState cs;
        // Right side wall (X = +4096, inward normal = (-1, 0, 0)), driving horizontally toward +Y
        cs.pos = {4078.5f, -2000.0f, 950.0f};
        cs.vel = {0.0f, 1150.0f, 0.0f};
        cs.rotMat.forward = {0.0f, 1.0f, 0.0f};
        cs.rotMat.right = {0.0f, 0.0f, -1.0f};
        cs.rotMat.up = {-1.0f, 0.0f, 0.0f};
        cs.isOnGround = true;
        car->SetState(cs);
        car->controls = CarControls();
        car->controls.throttle = 1.0f;
        arena->Step(10); // Settle on vertical wall with sticky force

        float startVy = car->GetState().vel.y;
        int walldashesCompleted = 0;
        for (int attempt = 0; attempt < 2; ++attempt) {
            // Single-tick jump off wall
            car->controls.jump = true;
            car->controls.pitch = 0.0f;
            car->controls.yaw = 0.0f;
            arena->Step(1);
            car->controls.jump = false;
            // Wait until wheels detach (~4-7 ticks)
            for (int w = 0; w < 12; ++w) {
                arena->Step(1);
                if (!car->GetState().isOnGround) break;
            }
            // Diagonal dodge INTO the +X wall: forwardDir2D=(0,1,0), rightDir2D=(-1,0,0) -> yaw=-1 pushes along -rightDir2D = (+1,0,0) INTO wall!
            car->controls.jump = true;
            car->controls.pitch = -1.0f;
            car->controls.yaw = -1.0f;
            arena->Step(1);
            car->controls.jump = false;
            car->controls.pitch = 0.0f;
            car->controls.yaw = 0.0f;
            // Wait to re-stick to wall with 3+ wheels (refreshing flip for chain walldash!)
            for (int r = 0; r < 24; ++r) {
                arena->Step(1);
                CarState st = car->GetState();
                if (st.isOnGround && !st.hasJumped && st.pos.x > 4065.0f) {
                    walldashesCompleted++;
                    break;
                }
            }
        }
        float endVy = car->GetState().vel.y;
        check(walldashesCompleted == 2 && (endVy - startVy) > 500.0f,
              "Chain Walldash (2x) re-sticks & gains speed (dVy)", endVy - startVy, 700.0f);
    }

    // 32. Curvedash: driving down R=256 side ramp pops nose off as front axle exits curve -> instant low wavedash
    {
        CarState cs;
        // Start on +X wall heading down toward floor curve (R=256)
        cs.pos = {4078.5f, 0.0f, 520.0f};
        cs.vel = {0.0f, 0.0f, -1350.0f};
        cs.rotMat.forward = {0.0f, 0.0f, -1.0f};
        cs.rotMat.right = {0.0f, -1.0f, 0.0f};
        cs.rotMat.up = {-1.0f, 0.0f, 0.0f};
        cs.isOnGround = true;
        car->SetState(cs);
        car->controls = CarControls();
        car->controls.throttle = 1.0f;

        bool jumpedCurve = false;
        bool curveDashed = false;
        float preSpd = 0.0f, postSpd = 0.0f, dashZ = 999.0f;
        for (int t = 0; t < 110; ++t) {
            CarState s = car->GetState();
            // Trigger 1-tick jump right at the R=256 ramp exit as curve compression rebounds onto flat turf!
            if (!jumpedCurve && s.isOnGround && s.pos.z < 20.0f && s.rotMat.up.z > 0.985f && s.vel.z > -160.0f) {
                car->controls.jump = true;
                arena->Step(1);
                car->controls.jump = false;
                jumpedCurve = true;
                continue;
            }
            if (jumpedCurve && !curveDashed && !s.isOnGround) {
                preSpd = std::fabs(s.vel.x);
                dashZ = s.pos.z;
                car->controls.jump = true;
                car->controls.pitch = -1.0f;
                arena->Step(1);
                car->controls.jump = false;
                car->controls.pitch = 0.0f;
                curveDashed = true;
                arena->Step(12);
                postSpd = std::fabs(car->GetState().vel.x);
                break;
            }
            arena->Step(1);
        }
        check(curveDashed && (postSpd - preSpd) > 350.0f && dashZ < 45.0f,
              "Curvedash off R=256 ramp fires low burst (dVx)", postSpd - preSpd, 480.0f);
    }

    delete arena;
    std::printf("\n=== Physics Verification Complete: %d failure(s) ===\n", failures);
    return failures == 0 ? 0 : 1;
}
