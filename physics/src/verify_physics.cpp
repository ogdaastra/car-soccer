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
        check(std::fabs(spd - 2300.0f) < 5.0f, "Boost max speed (cap=2300)", spd, 2300.0f);
        check(st.isSupersonic, "Supersonic active at 2300 UU/s", st.isSupersonic ? 1.f : 0.f, 1.f);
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

    delete arena;
    std::printf("\n=== Physics Verification Complete: %d failure(s) ===\n", failures);
    return failures == 0 ? 0 : 1;
}
