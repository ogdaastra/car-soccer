#include "Car.h"
#include "../../RLConst.h"
#include <cstring>

#include "../../../libsrc/bullet3-3.24/BulletDynamics/Dynamics/btDynamicsWorld.h"
#include "../CollisionMasks.h"

RS_NS_START

// Update our internal state from bullet and return it
CarState Car::GetState() {
	_internalState.pos = _rigidBody.getWorldTransform().m_origin * BT_TO_UU;

	// NOTE: rotMat already updated at the start of Car::_PostTickUpdate()

	_internalState.vel = _rigidBody.m_linearVelocity * BT_TO_UU;

	_internalState.angVel = _rigidBody.m_angularVelocity;

	return _internalState;
}

// Update our bullet stuff to this new state, replace our internal state with it
void Car::SetState(const CarState& state) {
	btTransform rbTransform;
	rbTransform.setOrigin(state.pos * UU_TO_BT);
	rbTransform.setBasis(state.rotMat);
	_rigidBody.getWorldTransform() = rbTransform;
	_rigidBody.m_linearVelocity = state.vel * UU_TO_BT;
	_rigidBody.m_angularVelocity = state.angVel;
	_rigidBody.updateInertiaTensor();

	_velocityImpulseCache = { 0, 0, 0 };
	_startPos = state.pos;

	_internalState = state;
	_internalState.tickCountSinceUpdate = 0;

	// Keep wheel ray contact state consistent with SetState's isOnGround/wheelsWithContact
	int anyWheel = 0;
	for (int i = 0; i < 4; i++) anyWheel += _internalState.wheelsWithContact[i] ? 1 : 0;
	if (_internalState.isOnGround && anyWheel == 0) {
		for (int i = 0; i < 4; i++) _internalState.wheelsWithContact[i] = true;
	}
	for (int i = 0; i < _bulletVehicle.m_wheelInfo.size() && i < 4; i++) {
		bool c = _internalState.wheelsWithContact[i];
		_bulletVehicle.m_wheelInfo[i].m_raycastInfo.m_isInContact = c;
		_bulletVehicle.m_wheelInfo[i].m_isInContactWithWorld = c;
		_bulletVehicle.m_wheelInfo[i].m_raycastInfo.m_contactNormalWS = c ? (btVector3)state.rotMat.up : btVector3(0, 0, 1);
		_bulletVehicle.m_wheelInfo[i].m_extraPushback = 0;
	}
}

void Car::Demolish(float respawnDelay) {
	_internalState.isDemoed = true;
	_internalState.demoRespawnTimer = respawnDelay;
}

void Car::Respawn(GameMode gameMode, int seed, float boostAmount) {
	using namespace RLConst;

	_RespawnAt(gameMode, Math::RandInt(0, CAR_RESPAWN_LOCATION_AMOUNT, seed), boostAmount);
}

void Car::_RespawnAt(GameMode gameMode, int spawnPosIndex, float boostAmount) {
	using namespace RLConst;

	CarState newState = CarState();

	const CarSpawnPos* spawnPosArray;
	switch (gameMode) {
	case GameMode::HOOPS:
		spawnPosArray = CAR_RESPAWN_LOCATIONS_HOOPS;
		break;
	case GameMode::DROPSHOT:
		spawnPosArray = CAR_RESPAWN_LOCATIONS_DROPSHOT;
		break;
	default:
		spawnPosArray = CAR_RESPAWN_LOCATIONS_SOCCAR;
	}

	CarSpawnPos spawnPos = spawnPosArray[spawnPosIndex];

	newState.pos = Vec(spawnPos.x, spawnPos.y * (team == Team::BLUE ? 1 : -1), CAR_RESPAWN_Z);
	newState.rotMat = Angle(spawnPos.yawAng + (team == Team::BLUE ? 0 : M_PI), 0.f, 0.f).ToRotMat();

	newState.boost = boostAmount;
	this->SetState(newState);
}

// Exact Rocket League input shaping (FUN_140396ca0):
// sensitivity >= 10 snaps any non-zero input to sign(input); otherwise clamp(input * sens, -1, 1).
static float ShapeInput(float input, float sens) {
	if (sens > 10.f || fabsf(sens - 10.f) < 0.001f) {
		return (input > 0.f) ? 1.f : (input < 0.f ? -1.f : 0.f);
	}
	return RS_CLAMP(input * sens, -1.f, 1.f);
}

// The game's 8-bit axis input (negatives /128, positives /127)
static float QuantizeAxisInput(float x) {
	float c = RS_CLAMP(x, -1.f, 1.f);
	float y = c < 0 ? RS_MAX(c * 128.f, -128.f) : RS_MIN(c * 127.f, 127.f);
	float w = ((y + 128.f) + (y + 128.f)) + 0.5f;
	int byte = ((int)rintf(w) >> 1) & 0xFF;
	float s = (float)byte - 128.f;
	return byte < 0x80 ? s * (1.f / 128.f) : s / 127.f;
}

void Car::_PreTickUpdate(GameMode gameMode, float tickTime, const MutatorConfig& mutatorConfig, int respawnPosIndex) {
	using namespace RLConst;

#ifndef RS_MAX_SPEED
	// Fix inputs
	controls.ClampFix();
#endif

	assert(_bulletVehicle.getNumWheels() == 4 || _bulletVehicle.getNumWheels() == 3);

	{ // Update simulation state
		if (_internalState.isDemoed) {
			_internalState.demoRespawnTimer = RS_MAX(_internalState.demoRespawnTimer - tickTime, 0);
			if (_internalState.demoRespawnTimer == 0)
				_RespawnAt(gameMode, respawnPosIndex, mutatorConfig.carSpawnBoostAmount);

			// Disable rigidbody simulation
			_rigidBody.m_activationState1 = DISABLE_SIMULATION;
			_rigidBody.m_collisionFlags |= btCollisionObject::CF_NO_CONTACT_RESPONSE;

			// Don't bother updating anything
		} else {
			// Prevent the car's RB from becoming inactive
			_rigidBody.m_activationState1 = ACTIVE_TAG;
			_rigidBody.m_collisionFlags &= ~btCollisionObject::CF_NO_CONTACT_RESPONSE;
		}
	}

	_planeContactsTick++;

	if (_internalState.isDemoed)
		return; // No other updates need to occur

	// The physics reads the game's quantized inputs; the raw controls come back at the end of the tick
	const CarControls rawControls = controls;
	controls.throttle = QuantizeAxisInput(controls.throttle);
	controls.steer = QuantizeAxisInput(controls.steer);
	controls.pitch = QuantizeAxisInput(controls.pitch);
	controls.yaw = QuantizeAxisInput(controls.yaw);
	controls.roll = QuantizeAxisInput(controls.roll);

	{ // Update supersonic, as the game does before the physics step: supersonic at the start speed, then until the speed
		// drops below the maintain speed or the car has spent SUPERSONIC_MAINTAIN_MAX_TIME below the start speed
		float speedSquared = (_rigidBody.m_linearVelocity * BT_TO_UU).length2();
		if (speedSquared >= SUPERSONIC_START_SPEED * SUPERSONIC_START_SPEED) {
			_internalState.isSupersonic = true;
			_internalState.supersonicTime = 0;
		} else if (_internalState.isSupersonic) {
			_internalState.supersonicTime += tickTime;
			if (_internalState.supersonicTime >= SUPERSONIC_MAINTAIN_MAX_TIME
				|| speedSquared < SUPERSONIC_MAINTAIN_MIN_SPEED * SUPERSONIC_MAINTAIN_MIN_SPEED) {
				_internalState.isSupersonic = false;
				_internalState.supersonicTime = 0;
			}
		}
	}

	bool jumpPressed = controls.jump && !_internalState.lastControls.jump;

	// Exact RL Car_TA.SetVehicleInput (Patch 57 / GA-1):
	// Holding boost while grounded (3+ wheels from previous tick) with boost > 0 forces input throttle = 1.0
	// so VehicleSim drive, wall grip, sticky force wall share, and auto-roll all see full throttle.
	_inputThrottle = (_internalState.isOnGround && controls.boost && _internalState.boost > 0) ? 1.f : controls.throttle;

	// Exact RL pre-physics component step (Car_TA FUN_140f1c600):
	// Jump, auto-flip, dodge/double-jump, air torque, flip timing/Z-damp, auto-flip torque, auto-roll,
	// sticky force, boost, air throttle, and speed caps ALL run BEFORE casting this tick's wheel rays.
	// This ensures every jump, flip, wavedash, zapdash, walldash, curvedash, chaindash, and horsedash
	// operates on last tick's wheel contacts and applies its press-tick impulses/torques cleanly!
	int numWheelsInContact = 0;
	for (int i = 0; i < _bulletVehicle.m_wheelInfo.size() && i < 4; i++)
		numWheelsInContact += _internalState.wheelsWithContact[i] ? 1 : 0;
	float forwardSpeed_UU = _bulletVehicle.getForwardSpeed() * BT_TO_UU;

	_UpdateJump(tickTime, mutatorConfig, jumpPressed);
	_UpdateAutoFlip(tickTime, mutatorConfig, jumpPressed);
	_UpdateDoubleJumpOrFlip(tickTime, mutatorConfig, jumpPressed, forwardSpeed_UU, rawControls.pitch);

	if (numWheelsInContact < 3) {
		_UpdateAirTorque(tickTime, mutatorConfig, numWheelsInContact == 0, rawControls.pitch);
	} else {
		_internalState.isFlipping = false;
	}
	_UpdateFlipTime(tickTime);
	_UpdateAutoFlipTorque(tickTime);

	// Auto-roll: active when throttling, not actively dodging, fewer than all wheels on world geometry,
	// and at least one wheel on world geometry or chassis body touching world.
	int numWheelsOnWorld = 0;
	for (int i = 0; i < _bulletVehicle.m_wheelInfo.size(); i++)
		numWheelsOnWorld += (_bulletVehicle.m_wheelInfo[i].m_raycastInfo.m_isInContact && _bulletVehicle.m_wheelInfo[i].m_isInContactWithWorld) ? 1 : 0;
	if (_inputThrottle && !_internalState.isFlipping && numWheelsOnWorld < _bulletVehicle.m_wheelInfo.size() &&
		(numWheelsOnWorld > 0 || _internalState.worldContact.hasContact))
		_UpdateAutoRoll(tickTime, mutatorConfig, numWheelsOnWorld);

	_internalState.worldContact.hasContact = false;

	_UpdateStickyForce(forwardSpeed_UU);

	bool wasBoosting = _internalState.isBoosting; // AirControl runs before Boost (1-tick air throttle lag)
	_UpdateBoost(tickTime, mutatorConfig, forwardSpeed_UU);

	// Exact RL AirControl air throttle: active only with 0 wheels in contact; uses previous tick's boost state
	float airThrottle = wasBoosting ? 1.f : _inputThrottle;
	if (numWheelsInContact == 0 && airThrottle != 0)
		_rigidBody.applyCentralForce(GetForwardDir() * airThrottle * RLConst::THROTTLE_AIR_ACCEL * UU_TO_BT * RLConst::CAR_MASS_BT);

	// Cap pre-physics impulses (jump, dodge, auto-flip) before casting wheel rays & running suspension
	_LimitVelocities();

	// Now cast this tick's wheel rays (in RL wheel order: FL, FR, BL, BR)
	_bulletVehicle.updateVehicleFirst(tickTime);

	// Update wheelsWithContact and handle exact RL OnGroundChanged landing reset
	numWheelsInContact = 0;
	for (int i = 0; i < _bulletVehicle.m_wheelInfo.size() && i < 4; i++) {
		bool inContact = _bulletVehicle.m_wheelInfo[i].m_raycastInfo.m_isInContact;
		_internalState.wheelsWithContact[i] = inContact;
		numWheelsInContact += inContact ? 1 : 0;
	}
	if (numWheelsInContact >= 3 && !_internalState.isOnGround) {
		// Real landing (OnGroundChanged): immediately clears hasJumped so zapdash, walldash, curvedash,
		// FeteLix jumps, and ball flip resets refresh jump/flip availability on the exact landing tick!
		_internalState.hasJumped = false;
	}
	_internalState.isOnGround = numWheelsInContact >= 3;

	forwardSpeed_UU = _bulletVehicle.getForwardSpeed() * BT_TO_UU;
	_UpdateWheels(tickTime, mutatorConfig, numWheelsInContact, forwardSpeed_UU);

	// Complete the btVehicleRL update (updateWheelBases, suspension, friction calculation & impulses)
	_bulletVehicle.updateVehicleSecond(tickTime);

	controls = rawControls;
}

void Car::_PostTickUpdate(GameMode gameMode, float tickTime, const MutatorConfig& mutatorConfig) {

	if (_internalState.isDemoed)
		return;

	_internalState.rotMat = _rigidBody.getWorldTransform().m_basis;

	// Update car contact cooldown timer
	if (_internalState.carContact.cooldownTimer > 0)
		_internalState.carContact.cooldownTimer = RS_MAX(_internalState.carContact.cooldownTimer - tickTime, 0);

	_internalState.lastControls = controls;
}

void Car::_FinishPhysicsTick(const MutatorConfig& mutatorConfig) {
	using namespace RLConst;

	if (_internalState.isDemoed)
		return;

	// Add velocity cache
	if (!_velocityImpulseCache.IsZero()) {
		_rigidBody.m_linearVelocity += _velocityImpulseCache;
		_velocityImpulseCache = { 0,0,0 };
	}

	// Exact RL end-of-tick RB-state read-back velocity clamp (linear <= 2300 UU/s, angular <= 5.5 rad/s)
	_LimitVelocities();

	_internalState.tickCountSinceUpdate++;
}

void Car::_LimitVelocities() {
	using namespace RLConst;

	btVector3
		vel = _rigidBody.m_linearVelocity,
		angVel = _rigidBody.m_angularVelocity;

	if (vel.length2() > (CAR_MAX_SPEED * UU_TO_BT) * (CAR_MAX_SPEED * UU_TO_BT))
		vel = vel.normalized() * (CAR_MAX_SPEED * UU_TO_BT);

	if (angVel.length2() > (CAR_MAX_ANG_SPEED * CAR_MAX_ANG_SPEED))
		angVel = angVel.normalized() * CAR_MAX_ANG_SPEED;

	_rigidBody.m_linearVelocity = vel;
	_rigidBody.m_angularVelocity = angVel;
}

// The game's rounding of a velocity component: truncated to 1 / scale, plus 0.1 / scale away from zero
static float RoundVelocity(float val, float scale) {
	float k = truncf(val * scale);
	return k == 0.0f ? 0.0f : (k + copysignf(0.1f, k)) / scale;
}

void Car::_TickStartUpdate(float tickTime) {
	using namespace RLConst;

	if (_internalState.isDemoed)
		return;

	{ // The game limits and rounds the car's state at the start of every tick
		_LimitVelocities();

		btVector3 pos = _rigidBody.getWorldTransform().m_origin * BT_TO_UU;
		btVector3 vel = _rigidBody.m_linearVelocity * BT_TO_UU;
		btVector3 angVel = _rigidBody.m_angularVelocity;
		_rigidBody.getWorldTransform().m_origin =
			btVector3(Math::RoundHalfUp(pos.x(), 100), Math::RoundHalfUp(pos.y(), 100), Math::RoundHalfUp(pos.z(), 100)) * UU_TO_BT;
		_rigidBody.m_linearVelocity =
			btVector3(RoundVelocity(vel.x(), 100), RoundVelocity(vel.y(), 100), RoundVelocity(vel.z(), 100)) * UU_TO_BT;
		_rigidBody.m_angularVelocity =
			btVector3(RoundVelocity(angVel.x(), 10000), RoundVelocity(angVel.y(), 10000), RoundVelocity(angVel.z(), 10000));
	}

	_startPos = _rigidBody.getWorldTransform().m_origin * BT_TO_UU;
	_startVel = _rigidBody.m_linearVelocity;
}

void Car::_PlaneContactsCallback(btPersistentManifold* manifold, const btCollisionObject* carObj, const btCollisionObject* planeObj, bool store) {
	if (carObj->getUserIndex() != BT_USERINFO_TYPE_CAR)
		return;
	Car* car = (Car*)carObj->getUserPointer();

	// One slot per plane
	PlaneContacts* slot = nullptr;
	for (auto& entry : car->_planeContacts) {
		if (entry.plane == planeObj || !entry.plane) {
			slot = &entry;
			break;
		}
	}
	if (!slot)
		return;

	if (store) {
		slot->plane = planeObj;
		slot->tick = car->_planeContactsTick;
		slot->numPoints = manifold->getNumContacts();
		for (int i = 0; i < slot->numPoints; i++)
			slot->points[i] = manifold->getContactPoint(i);
	} else if (slot->plane == planeObj && slot->tick + 1 == car->_planeContactsTick) {
		// Only last tick's points: a pair not processed last tick starts empty
		for (int i = 0; i < slot->numPoints; i++)
			manifold->addManifoldPoint(slot->points[i], true);
	}
}

void Car::_BulletSetup(GameMode gameMode, btDynamicsWorld* bulletWorld, const MutatorConfig& mutatorConfig) {
	// Set up rigidbody and collision shapes
	btVector3 halfExtents = (config.hitboxSize * UU_TO_BT) / 2;
	_childHitboxShape = btBoxShape(halfExtents);
	// Exact IEEE-754 inner half-extents and margin read live from Rocket League for all 6 presets
	// so every body's inertia tensor and edge/corner bounces match RL to the bit.
	{
		struct ExactBox { const CarConfig* preset; uint32_t x, y, z, margin; };
		static const ExactBox EXACT_BOXES[] = {
			{ &CAR_CONFIG_OCTANE,   0x3f954d13, 0x3f540dc2, 0x3eb22419, 0x3d1e58fa },
			{ &CAR_CONFIG_DOMINUS,  0x3fa29eaf, 0x3f52f1a0, 0x3e9bc01a, 0x3d0a71df },
			{ &CAR_CONFIG_PLANK,    0x3fa401bf, 0x3f56fdbd, 0x3e92f82a, 0x3d02a3b4 },
			{ &CAR_CONFIG_BREAKOUT, 0x3fa74fd3, 0x3f4c230f, 0x3e972474, 0x3d06594b },
			{ &CAR_CONFIG_HYBRID,   0x3fa1179a, 0x3f4f6a8d, 0x3ea8eccd, 0x3d1627d3 },
			{ &CAR_CONFIG_MERC,     0x3f989a16, 0x3f4089d3, 0x3ecd9d4d, 0x3d23d70a },
		};
		auto bits = [](uint32_t u) { float f; std::memcpy(&f, &u, sizeof f); return f; };
		for (const ExactBox& box : EXACT_BOXES) {
			if (config.hitboxSize != box.preset->hitboxSize) continue;
			_childHitboxShape.btConvexInternalShape::setMargin(bits(box.margin));
			_childHitboxShape.setImplicitShapeDimensions(btVector3(bits(box.x), bits(box.y), bits(box.z)));
			break;
		}
	}
	_compoundShape = btCompoundShape(false, 1);

	btTransform hitboxOffsetTransform = btTransform();
	hitboxOffsetTransform.setIdentity();
	auto gameLocal = [](float uu) { return ((uu * 0.02f) * 50.0f) * 0.02f; };
	const Vec& hitboxOffset = config.hitboxPosOffset;
	hitboxOffsetTransform.setOrigin(btVector3(gameLocal(hitboxOffset.x), gameLocal(hitboxOffset.y), gameLocal(hitboxOffset.z)));
	_compoundShape.addChildShape(hitboxOffsetTransform, &_childHitboxShape);

	btVector3 localInertia(0, 0, 0);
	_childHitboxShape.calculateLocalInertia(RLConst::CAR_MASS_BT, localInertia);

	btRigidBody::btRigidBodyConstructionInfo rbInfo
		= btRigidBody::btRigidBodyConstructionInfo(RLConst::CAR_MASS_BT, NULL, &_compoundShape, localInertia);

	btTransform carTransform = btTransform();
	carTransform.setIdentity();
	rbInfo.m_startWorldTransform = carTransform;

	_rigidBody = btRigidBody(rbInfo);
	_rigidBody.setUserIndex(BT_USERINFO_TYPE_CAR);
	_rigidBody.setUserPointer(this);

	_rigidBody.m_collisionFlags |= btCollisionObject::CF_CUSTOM_MATERIAL_CALLBACK | btCollisionObject::CF_ROCKETSIM_CAR;

	_rigidBody.m_friction = RLConst::CAR_COLLISION_FRICTION;
	_rigidBody.m_restitution = RLConst::CAR_COLLISION_RESTITUTION;

	// Disable gyroscopic force
	_rigidBody.m_rigidbodyFlags = 0;
	
	// We want our car and our suspension rays to collide with the dropshot floor
	int extraCollisionMask = CollisionMasks::DROPSHOT_FLOOR;

	// Add rigidbody to world
	bulletWorld->addRigidBody(
		&_rigidBody, btBroadphaseProxy::DefaultFilter | extraCollisionMask, btBroadphaseProxy::AllFilter
	);

	{ // Set up actual vehicle stuff
		_bulletVehicleRaycaster = btDefaultVehicleRaycaster(bulletWorld);

		btVehicleRL::btVehicleTuning tuning = btVehicleRL::btVehicleTuning();

		_bulletVehicle = btVehicleRL(tuning, &_rigidBody, &_bulletVehicleRaycaster, bulletWorld, extraCollisionMask);

		// Match RL with X forward, Y right, Z up
		_bulletVehicle.setCoordinateSystem(1, 2, 0);

		// Set up wheel directions with RL coordinate system
		btVector3 wheelDirectionCS(0, 0, -1), wheelAxleCS(0, -1, 0);

		{ // Set up wheels
			int numWheels = 4;//config.threeWheels ? 3 : 4;
			for (int i = 0; i < numWheels; i++) {
				bool front = i < 2;
				if (numWheels == 3)
					front = i == 0;

				bool left = i % 2;

				float radius = front ? config.frontWheels.wheelRadius : config.backWheels.wheelRadius;
				btVector3 wheelRayStartOffset =
					front ? config.frontWheels.connectionPointOffset : config.backWheels.connectionPointOffset;

				if (left)
					wheelRayStartOffset.y() *= -1;

				float suspensionRestLength =
					front ? config.frontWheels.suspensionRestLength : config.backWheels.suspensionRestLength;

				suspensionRestLength -= RLConst::BTVehicle::MAX_SUSPENSION_TRAVEL;

				_bulletVehicle.addWheel(
					wheelRayStartOffset * UU_TO_BT,
					wheelDirectionCS, wheelAxleCS,
					suspensionRestLength * UU_TO_BT,
					radius * UU_TO_BT, tuning, true);

				{ // Fix wheel info data
					using namespace RLConst::BTVehicle;

					btWheelInfoRL& wheelInfo = _bulletVehicle.m_wheelInfo[i];
					wheelInfo.m_suspensionStiffness = SUSPENSION_STIFFNESS;
					wheelInfo.m_wheelsDampingCompression = WHEELS_DAMPING_COMPRESSION;
					wheelInfo.m_wheelsDampingRelaxation = WHEELS_DAMPING_RELAXATION;
					wheelInfo.m_maxSuspensionTravelCm = (MAX_SUSPENSION_TRAVEL * UU_TO_BT) * 100; // Exact RL 12.0 UU travel
					wheelInfo.m_maxSuspensionForce = FLT_MAX; // Don't think there's a limit
					wheelInfo.m_bIsFrontWheel = front;
				}
			}
		}

		{ // The game's suspension force scale is half the car's mass times the other axle's share of the wheelbase
			float mass = 1.f / _rigidBody.getInvMass();
			float frontX = _bulletVehicle.m_wheelInfo[0].m_chassisConnectionPointCS.x();
			float backX = -_bulletVehicle.m_wheelInfo[2].m_chassisConnectionPointCS.x();
			float front, back;
			if (frontX < 0 || backX < 0) {
				front = back = (mass * 0.5f) * 0.5f;
			} else {
				float backShare = (frontX / (backX + frontX)) * mass;
				front = (mass - backShare) * 0.5f;
				back = backShare * 0.5f;
			}
			for (int i = 0; i < _bulletVehicle.m_wheelInfo.size(); i++)
				_bulletVehicle.m_wheelInfo[i].m_suspensionForceScale = _bulletVehicle.m_wheelInfo[i].m_bIsFrontWheel ? front : back;
		}

		// The game ignores wheel hits closer to the hardpoint than half the car's body box height minus 1 uu (the body box
		// is the hitbox 1.25 uu thinner on each face)
		float minHitDist = (config.hitboxSize.z * 0.5f - 2.25f) * UU_TO_BT;
		_bulletVehicle.m_minHitDistSq = minHitDist * minHitDist;

		// Per-body Ackermann-adjusted steer and powerslide curves (matches RocketGPU bit-exact per-hitbox turning radius):
		// With Ackermann steering off, Rocket League replaces each key angle a by mean(a, atan(L / (T + L / tan(a)))),
		// where L = wheelbase (front_x - back_x) and T = front track (2 * front_y).
		if (!config.threeWheels) {
			constexpr float DEG2RAD = 0.01745329238474369f;
			const float L = config.frontWheels.connectionPointOffset.x - config.backWheels.connectionPointOffset.x;
			const float T = 2.0f * config.frontWheels.connectionPointOffset.y;
			auto ackermannRad = [L, T, DEG2RAD](float deg) -> float {
				float a = deg * DEG2RAD;
				float outer = atanf(L / (T + L / tanf(a)));
				return 0.5f * (a + outer);
			};
			_steerCurve = LinearPieceCurve{{
				{0.f,    ackermannRad(35.0f)},
				{500.f,  ackermannRad(20.0f)},
				{1000.f, ackermannRad(11.0f)},
				{1500.f, ackermannRad(6.25f)},
				{1750.f, ackermannRad(5.0f)},
				{3000.f, ackermannRad(2.0f)},
			}};
			_powerslideSteerCurve = LinearPieceCurve{{
				{0.f,    ackermannRad(25.0f)},
				{2500.f, ackermannRad(7.5f)},
			}};
		} else {
			_steerCurve = RLConst::STEER_ANGLE_FROM_SPEED_CURVE_THREEWHEEL;
			_powerslideSteerCurve = RLConst::POWERSLIDE_STEER_ANGLE_FROM_SPEED_CURVE;
		}
	}

	_internalState.boost = mutatorConfig.carSpawnBoostAmount;
}

bool CarState::HasFlipOrJump() const {
	return 
		isOnGround || 
		(!hasFlipped && !hasDoubleJumped && airTimeSinceJump < RLConst::DOUBLEJUMP_MAX_DELAY);
}

bool CarState::HasFlipReset() const {
	return !isOnGround && HasFlipOrJump() && !hasJumped;
}

bool CarState::GotFlipReset() const {
	return !isOnGround && !hasJumped;
}

void CarState::Serialize(DataStreamOut& out) const {
	ballHitInfo.Serialize(out);

	out.WriteMultiple(
		CARSTATE_SERIALIZATION_FIELDS
	);
}

void CarState::Deserialize(DataStreamIn& in) {

	ballHitInfo.Deserialize(in);

	in.ReadMultiple(
		CARSTATE_SERIALIZATION_FIELDS
	);
}

void Car::Serialize(DataStreamOut& out) {
	out.WriteMultiple(CAR_CONTROLS_SERIALIZATION_FIELDS(controls));
	out.WriteMultiple(CAR_CONFIG_SERIALIZATION_FIELDS(config));
	GetState().Serialize(out);
}

void Car::_Deserialize(DataStreamIn& in) {
	in.ReadMultiple(CAR_CONTROLS_SERIALIZATION_FIELDS(controls));
	in.ReadMultiple(CAR_CONFIG_SERIALIZATION_FIELDS(config));
	CarState newState;
	newState.Deserialize(in);
	_internalState = newState;
}

void Car::_UpdateWheels(float tickTime, const MutatorConfig& mutatorConfig, int numWheelsInContact, float forwardSpeed_UU) {
	using namespace RLConst;

	float absForwardSpeed_UU = abs(forwardSpeed_UU);

	{ // Increase/decrease handbrake value from input
		if (controls.handbrake) {
			_internalState.handbrakeVal += POWERSLIDE_RISE_RATE * tickTime;
		} else {
			_internalState.handbrakeVal -= POWERSLIDE_FALL_RATE * tickTime;
		}
		_internalState.handbrakeVal = RS_CLAMP(_internalState.handbrakeVal, 0, 1);
	}

	// Exact RL Car_TA.SetVehicleInput: _inputThrottle is 1.0 when boosting on ground (3+ wheels & boost > 0)
	float realThrottle = _inputThrottle;
	float realBrake = 0;

	{ // Update throttle/brake forces
		float driveSpeedScale = DRIVE_SPEED_TORQUE_FACTOR_CURVE.GetOutput(absForwardSpeed_UU);

		float engineThrottle = realThrottle;

		if (controls.handbrake) {
			// Real throttle is unchanged from the input throttle when powersliding
		} else {
			float absThrottle = abs(realThrottle);

			if (absThrottle > THROTTLE_DEADZONE) {
				if (absForwardSpeed_UU > STOPPING_FORWARD_VEL && RS_SGN(realThrottle) != RS_SGN(forwardSpeed_UU)) {
					// Full brake is applied if we are trying to drive in the opposite direction
					realBrake = 1;

					if (absForwardSpeed_UU > BRAKING_NO_THROTTLE_SPEED_THRESH) {
						// Kill actual throttle (we can't throttle and brake at the same time, even backwards)
						engineThrottle = 0;
					}
				}
			} else {
				// No throttle, we are coasting
				engineThrottle = 0;

				// Apply coasting brake, we full-brake when coasting very slowly
				bool shouldFullStop = (absForwardSpeed_UU < STOPPING_FORWARD_VEL);
				realBrake = shouldFullStop ? 1 : COASTING_BRAKE_FACTOR;
			}
		}

		if (numWheelsInContact < 3)
			driveSpeedScale /= 4;

		float driveEngineForce = engineThrottle * (THROTTLE_TORQUE_AMOUNT * UU_TO_BT) * driveSpeedScale;
		float driveBrakeForce = realBrake * (BRAKE_TORQUE_AMOUNT * UU_TO_BT);
		for (int i = 0; i < _bulletVehicle.m_wheelInfo.size(); i++) {
			_bulletVehicle.m_wheelInfo[i].m_engineForce = driveEngineForce;
			_bulletVehicle.m_wheelInfo[i].m_brake = driveBrakeForce;
		}
	}

	{ // Update steering using this car body's exact Ackermann-adjusted curve
		float steerAngle = _steerCurve.GetOutput(absForwardSpeed_UU);

		if (_internalState.handbrakeVal) {
			steerAngle +=
				(_powerslideSteerCurve.GetOutput(absForwardSpeed_UU) - steerAngle)
				* _internalState.handbrakeVal;
		}

		steerAngle *= ShapeInput(controls.steer, config.steeringSensitivity);
		_bulletVehicle.m_wheelInfo[0].m_steerAngle = steerAngle;
		_bulletVehicle.m_wheelInfo[1].m_steerAngle = steerAngle;
	}

	// Exact RL VehicleSim: turn wheels to this tick's steer angle BEFORE measuring wheel slip
	_bulletVehicle.updateWheelBases();

	{ // Update friction
		for (int i = 0; i < _bulletVehicle.m_wheelInfo.size(); i++) {
			auto& wheel = _bulletVehicle.m_wheelInfo[i];
			if (wheel.m_raycastInfo.m_groundObject) {

				btVector3
					vel = _rigidBody.m_linearVelocity,
					angularVel = _rigidBody.m_angularVelocity;

				btVector3
					latDir = wheel.m_worldTransform.getBasis().getColumn(1),
					longDir = latDir.cross(wheel.m_raycastInfo.m_contactNormalWS);

				float frictionCurveInput = 0;

				btVector3 wheelDelta = wheel.m_raycastInfo.m_hardPointWS - _rigidBody.getWorldTransform().m_origin;

				auto crossVec = (angularVel.cross(wheelDelta) + vel) * BT_TO_UU;

				float baseFriction = abs(crossVec.dot(latDir));

				// Significant friction results in lateral slip
				if (baseFriction > 5)
					frictionCurveInput = baseFriction / (abs(crossVec.dot(longDir)) + baseFriction);

				float latFriction = (config.threeWheels ? LAT_FRICTION_CURVE_THREEWHEEL : LAT_FRICTION_CURVE).GetOutput(frictionCurveInput);
				float longFriction = LONG_FRICTION_CURVE.GetOutput(frictionCurveInput);

				if (_internalState.handbrakeVal) {
					float handbrakeAmount = _internalState.handbrakeVal;

					latFriction *= (HANDBRAKE_LAT_FRICTION_FACTOR_CURVE.GetOutput(frictionCurveInput) - 1) * handbrakeAmount + 1;
					longFriction *= (HANDBRAKE_LONG_FRICTION_FACTOR_CURVE.GetOutput(frictionCurveInput) - 1) * handbrakeAmount + 1;
				} else {
					longFriction = 1; // If we aren't powersliding, it's not scaled down
				}

				// Exact RL wall grip: only sticky on world surfaces when _inputThrottle != 0
				bool isContactSticky = _inputThrottle != 0 && wheel.m_isInContactWithWorld;

				if (!isContactSticky) {
					float nonStickyScale = NON_STICKY_FRICTION_FACTOR_CURVE.GetOutput(wheel.m_raycastInfo.m_contactNormalWS.z());
					latFriction *= nonStickyScale;
					longFriction *= nonStickyScale;
				}

				wheel.m_latFriction = latFriction;
				wheel.m_longFriction = longFriction;
			}
		}
	}
}

void Car::_UpdateStickyForce(float forwardSpeed_UU) {
	using namespace RLConst;

	bool wheelsHaveWorldContact = false;
	for (int i = 0; i < _bulletVehicle.m_wheelInfo.size(); i++)
		wheelsHaveWorldContact |= _bulletVehicle.m_wheelInfo[i].m_isInContactWithWorld;

	// Update sticky forces if at least 1 wheel has world contact (uses previous tick's rays)
	if (wheelsHaveWorldContact) {
		btVector3 upwardsDir = _bulletVehicle.getUpwardsDirFromWheelContacts();

		bool fullStick = (_inputThrottle != 0) || (abs(forwardSpeed_UU) > STOPPING_FORWARD_VEL);

		float stickyForceScale = config.threeWheels ? 0 : 0.5f;
		if (fullStick)
			stickyForceScale += 1 - abs(upwardsDir.z());

		_rigidBody.applyCentralForce(upwardsDir * stickyForceScale * (GRAVITY_Z * UU_TO_BT) * CAR_MASS_BT);
	}
}

void Car::_UpdateBoost(float tickTime, const MutatorConfig& mutatorConfig, float forwardSpeed_UU) {
	using namespace RLConst;

	// Exact RL boost: first boost tick is free; while boosting, boost is paid first and stops without pushing once empty
	bool push;
	if (_internalState.isBoosting) {
		_internalState.boost = RS_MAX(_internalState.boost - mutatorConfig.boostUsedPerSecond * tickTime, 0);
		bool minTimeDone = !controls.boost && _internalState.boostingTime >= BOOST_MIN_TIME;
		push = !(_internalState.boost == 0 || minTimeDone);
	} else {
		push = controls.boost && _internalState.boost > 0;
	}
	_internalState.isBoosting = push;

	if (push) {
		// In the air (0 wheels touching anything), AirControl applies THROTTLE_AIR_ACCEL, so Boost applies boostAccelAir - THROTTLE_AIR_ACCEL
		bool anyWheelContact = false;
		for (int i = 0; i < 4; i++)
			anyWheelContact |= _internalState.wheelsWithContact[i];
		float boostAccel = anyWheelContact ? mutatorConfig.boostAccelGround : (mutatorConfig.boostAccelAir - THROTTLE_AIR_ACCEL);
		_rigidBody.applyCentralForce(boostAccel * UU_TO_BT * GetForwardDir() * CAR_MASS_BT);
		_internalState.boostingTime += tickTime;
		_internalState.timeSinceBoosted = 0;
	} else {
		_internalState.boostingTime = 0;
		_internalState.timeSinceBoosted += tickTime;

		// Recharge boost
		if (mutatorConfig.rechargeBoostEnabled)
			if (_internalState.timeSinceBoosted >= mutatorConfig.rechargeBoostDelay)
				_internalState.boost += mutatorConfig.rechargeBoostPerSecond * tickTime;
	}

	_internalState.boost = RS_MIN(RS_MAX(_internalState.boost, 0), RLConst::BOOST_MAX);
}

void Car::_UpdateJump(float tickTime, const MutatorConfig& mutatorConfig, bool jumpPressed) {
	using namespace RLConst;

	// Exact RL CarComponent_Jump_TA: ground jump requires !hasJumped, which clears either on a real landing
	// (OnGroundChanged in _PreTickUpdate) or after JUMP_LEAVE_GROUND_TIME (0.125s) post-jump while still grounded.
	if (_internalState.isOnGround && !_internalState.isJumping && _internalState.hasJumped &&
	    _internalState.jumpTime >= JUMP_LEAVE_GROUND_TIME)
		_internalState.hasJumped = false;

	if (_internalState.isJumping) {
		_internalState.jumpReleased |= !controls.jump;
		if (_internalState.jumpTime < JUMP_MIN_TIME || (!_internalState.jumpReleased && _internalState.jumpTime < JUMP_MAX_TIME)) {
			// Continue jump
			_internalState.isJumping = true;
		} else {
			// End jump; jumpTime now tracks time since jump ended
			_internalState.isJumping = false;
			_internalState.jumpTime = 0;
		}
	} else if (_internalState.isOnGround && jumpPressed && !_internalState.hasJumped) {
		// Start jumping
		_internalState.isJumping = true;
		_internalState.jumpReleased = false;
		_internalState.jumpTime = 0;
		btVector3 jumpStartForce = GetUpDir() * mutatorConfig.jumpImmediateForce * UU_TO_BT * CAR_MASS_BT;
		_rigidBody.applyCentralImpulse(jumpStartForce);
	}

	if (_internalState.isJumping) {
		_internalState.hasJumped = true;

		// Exact RL: full JumpForce from the press tick onward
		btVector3 totalJumpForce = GetUpDir() * mutatorConfig.jumpAccel;
		_rigidBody.applyCentralForce(totalJumpForce * UU_TO_BT * CAR_MASS_BT);
	}

	if (_internalState.isJumping || _internalState.hasJumped) {
		_internalState.jumpTime += tickTime;
	}
}

void Car::_UpdateAirTorque(float tickTime, const MutatorConfig& mutatorConfig, bool updateAirControl, float rawPitch) {
	using namespace RLConst;

	btVector3
		dirPitch_right = -GetRightDir(),
		dirYaw_up = GetUpDir(),
		dirRoll_forward = -GetForwardDir();

	// Exact RL AirControl runs during dodges AND auto-flips (pitch input locked during dodge / post-dodge window,
	// yaw & roll steer freely, all 3 axes damped).
	bool doAirControl = true;
	if (_internalState.isFlipping)
		_internalState.isFlipping = _internalState.hasFlipped && _internalState.flipTime < FLIP_TORQUE_TIME;

	if (_internalState.isFlipping) {

		btVector3 relDodgeTorque = _internalState.flipRelTorque;

		if (!_internalState.flipRelTorque.IsZero()) {
			// Flip cancel check: cancels pitch torque once active for >= FLIP_TORQUE_MIN_TIME (0.041s),
			// using raw (pre-sensitivity) quantized -pitch while leaving roll torque untouched.
			const float cancelPitch = (_internalState.flipTime >= FLIP_TORQUE_MIN_TIME) ? -QuantizeAxisInput(-rawPitch) : 0;
			float pitchScale = 1;
			if (relDodgeTorque.y() != 0 && cancelPitch != 0) {
				if (RS_SGN(relDodgeTorque.y()) == RS_SGN(cancelPitch)) {

#ifndef RS_MAX_SPEED
					pitchScale = 1 - RS_MIN(abs(cancelPitch), 1);
#else
					pitchScale = 1 - abs(cancelPitch);
#endif
				}
			}

			relDodgeTorque.y() *= pitchScale;

			btVector3 dodgeTorque = relDodgeTorque * btVector3(FLIP_TORQUE_X, FLIP_TORQUE_Y, 0);
			_rigidBody.applyTorque(_rigidBody.m_invInertiaTensorWorld.inverse() * _rigidBody.getWorldTransform().m_basis * dodgeTorque);
		}
	}

	doAirControl &= updateAirControl;
	if (doAirControl) {

		float pitchTorqueScale = 1;

		// Air control sensitivity & keyboard air-pitch safety apply only here (never to dodge/cancel)
		float
			airPitch = controls.airPitchSafety ? 0.f : ShapeInput(controls.pitch, config.airControlSensitivity),
			airYaw = ShapeInput(controls.yaw, config.airControlSensitivity),
			airRoll = ShapeInput(controls.roll, config.airControlSensitivity);

		btVector3 torque;
		if (airPitch || airYaw || airRoll) {

			if (_internalState.isFlipping) {
				pitchTorqueScale = 0;
			} else if (_internalState.hasFlipped) {
				if (_internalState.flipTime < FLIP_TORQUE_TIME + FLIP_PITCHLOCK_EXTRA_TIME)
					pitchTorqueScale = 0;
			}
			// Exact RL GA-5: 0.3s extra pitch lock after a wavedash / mid-flip landing
			if (_internalState.dodgePitchLockTime > tickTime / 2)
				pitchTorqueScale = 0;

			torque = (airPitch * dirPitch_right * pitchTorqueScale * CAR_AIR_CONTROL_TORQUE.x) +
				(airYaw * dirYaw_up * CAR_AIR_CONTROL_TORQUE.y) +
				(airRoll * dirRoll_forward * CAR_AIR_CONTROL_TORQUE.z);
		} else {
			torque = { 0, 0, 0 };
		}

		auto angVel = _rigidBody.m_angularVelocity;

		float
			dampPitch = dirPitch_right.dot(angVel) * CAR_AIR_CONTROL_DAMPING.x * (1 - abs(doAirControl ? (airPitch * pitchTorqueScale) : 0)),
			dampYaw = dirYaw_up.dot(angVel) * CAR_AIR_CONTROL_DAMPING.y * (1 - abs(doAirControl ? airYaw : 0)),
			dampRoll = dirRoll_forward.dot(angVel) * CAR_AIR_CONTROL_DAMPING.z;

		btVector3 damping =
			(dirYaw_up * dampYaw) +
			(dirPitch_right * dampPitch) +
			(dirRoll_forward * dampRoll);
		_rigidBody.applyTorque(_rigidBody.m_invInertiaTensorWorld.inverse() * (torque - damping) * CAR_TORQUE_SCALE);
	}
}

void Car::_UpdateDoubleJumpOrFlip(float tickTime, const MutatorConfig& mutatorConfig, bool jumpPressed, float forwardSpeed_UU, float rawPitch) {
	using namespace RLConst;

	float tickTimeScale = tickTime / (1 / 120.f);

	if (_internalState.isOnGround) {
		// Exact RL GA-5: landing while a dodge is still active starts the 0.3s post-dodge pitch lock (wavedash)
		if (_internalState.isFlipping)
			_internalState.dodgePitchLockTime = FLIP_PITCHLOCK_EXTRA_TIME;
		_internalState.hasDoubleJumped = false;
		_internalState.hasFlipped = false;
		_internalState.airTime = 0;
		_internalState.airTimeSinceJump = 0;
		_internalState.flipTime = 0;
	} else {
		_internalState.airTime += tickTime;

		if (_internalState.hasJumped && !_internalState.isJumping) {
			_internalState.airTimeSinceJump += tickTime;
		} else {
			_internalState.airTimeSinceJump = 0;
		}

		if (jumpPressed && _internalState.airTimeSinceJump < DOUBLEJUMP_MAX_DELAY) {
			// Exact RL C-2: dodge forward axis is quantized -rawPitch
			float dodgeForward = QuantizeAxisInput(-rawPitch);
			float inputMagnitude = abs(controls.yaw) + abs(dodgeForward) + abs(controls.roll);
			bool isFlipInput = inputMagnitude >= config.dodgeDeadzone;

			bool canUse;
			if (isFlipInput) {
				canUse = (!_internalState.hasDoubleJumped && !_internalState.hasFlipped) || mutatorConfig.unlimitedFlips;
			} else {
				canUse = (!_internalState.hasDoubleJumped && !_internalState.hasFlipped) || mutatorConfig.unlimitedDoubleJumps;
			}

			if (_internalState.isAutoFlipping)
				canUse = false;

			if (canUse) {
				if (isFlipInput) {
					// Begin flipping
					_internalState.flipTime = 0;
					_internalState.hasFlipped = true;
					_internalState.isFlipping = true;

					{
						float forwardSpeedRatio = abs(forwardSpeed_UU) / CAR_MAX_SPEED;

						// Exact RL SetDodgeSettings & GetDodgeImpulse:
						// 1. Normalize (dodgeForward, yaw + roll, 0) FIRST with no pre-norm deadzone
						// 2. Compute UE3 integer-rounded dodge torque from that normalized vector
						// 3. Zero impulse components <= 0.1 AFTER normalization
						btVector3 dodgeDir = btVector3(dodgeForward, controls.yaw + controls.roll, 0);
						float dodgeLenSq = dodgeDir.length2();
						dodgeDir = (dodgeLenSq >= 1e-8f) ? (dodgeDir / sqrtf(dodgeLenSq)) : btVector3(0, 0, 0);

						auto roundUE = [](float val) { return floorf(val + 0.5f); };
						float torqueRoll = roundUE(FLIP_TORQUE_X * -dodgeDir.y());
						float torquePitch = roundUE(FLIP_TORQUE_Y * dodgeDir.x());
						_internalState.flipRelTorque = btVector3(
							torqueRoll / FLIP_TORQUE_X / tickTimeScale,
							torquePitch / FLIP_TORQUE_Y / tickTimeScale,
							0
						);

						if (abs(dodgeDir.x()) <= 0.1f) dodgeDir.x() = 0;
						if (abs(dodgeDir.y()) <= 0.1f) dodgeDir.y() = 0;

						if (!dodgeDir.fuzzyZero()) {
							bool shouldDodgeBackwards;
							if (abs(forwardSpeed_UU) < 100.0f) {
								shouldDodgeBackwards = dodgeDir.x() < 0.0f;
							} else {
								shouldDodgeBackwards = (dodgeDir.x() >= 0.0f) != (forwardSpeed_UU >= 0.0f);
							}

							const float dodgeImp = FLIP_INITIAL_VEL_SCALE * CAR_MASS_BT;
							const float dodgeImpX = shouldDodgeBackwards
								? rintf(dodgeImp * FLIP_BACKWARD_IMPULSE_SCALE_X)
								: dodgeImp;
							Vec initalDodgeVel(dodgeDir.x() * (dodgeImpX / CAR_MASS_BT), dodgeDir.y() * FLIP_INITIAL_VEL_SCALE, 0.f);

							float maxSpeedScaleX =
								shouldDodgeBackwards ? FLIP_BACKWARD_IMPULSE_MAX_SPEED_SCALE : FLIP_FORWARD_IMPULSE_MAX_SPEED_SCALE;

							initalDodgeVel.x *= ((maxSpeedScaleX - 1) * forwardSpeedRatio) + 1.f;
							initalDodgeVel.y *= ((FLIP_SIDE_IMPULSE_MAX_SPEED_SCALE - 1) * forwardSpeedRatio) + 1.f;

							Vec forwardDir2D = GetForwardDir().To2D().Normalized();
							Vec rightDir2D = Vec(-forwardDir2D.y, forwardDir2D.x, 0.f);

							Vec finalDeltaVel = initalDodgeVel.x * forwardDir2D + initalDodgeVel.y * rightDir2D;

							_rigidBody.applyCentralImpulse(finalDeltaVel * UU_TO_BT * CAR_MASS_BT);
						}
					}
				} else {
					// Double jump, add upwards velocity
					btVector3 jumpStartForce = GetUpDir() * JUMP_IMMEDIATE_FORCE * UU_TO_BT * CAR_MASS_BT;
					_rigidBody.applyCentralImpulse(jumpStartForce);

					_internalState.hasDoubleJumped = true;
				}
			}
		}
	}
}

void Car::_UpdateFlipTime(float tickTime) {
	using namespace RLConst;

	float tickTimeScale = tickTime / (1 / 120.f);

	// Exact RL CarComponent_Dodge_TA: active time before this tick drives both dodge torque and Z damping
	// (0.15s..0.65s while falling, 0.15s..0.21s while rising), then advances after.
	if (_internalState.isFlipping) {
		if (_internalState.flipTime <= FLIP_TORQUE_TIME) {
			if (_internalState.flipTime >= FLIP_Z_DAMP_START &&
			    (_rigidBody.m_linearVelocity.z() < 0 || _internalState.flipTime < FLIP_Z_DAMP_END)) {
				_rigidBody.m_linearVelocity.z() *= powf(1 - FLIP_Z_DAMP_120, tickTimeScale);
			}
		}
		_internalState.flipTime += tickTime;
	} else if (_internalState.hasFlipped) {
		// Keep incrementing after flip ends for FLIP_PITCHLOCK_EXTRA_TIME
		_internalState.flipTime += tickTime;
	}
	_internalState.dodgePitchLockTime = RS_MAX(_internalState.dodgePitchLockTime - tickTime, 0.f);
}

void Car::_UpdateAutoFlip(float tickTime, const MutatorConfig& mutatorConfig, bool jumpPressed) {
	using namespace RLConst;

	if (
		jumpPressed &&
		!_internalState.isAutoFlipping && !_internalState.isFlipping &&
		_internalState.worldContact.hasContact &&
		_internalState.worldContact.contactNormal.z > CAR_AUTOFLIP_NORMZ_THRESH &&
		_internalState.worldContact.contactNormal.Dot(GetUpDir()) < CAR_AUTOFLIP_UP_DOT_THRESH
		) {

		Angle angles = Angle::FromRotMat(_internalState.rotMat);
		float absRoll = abs(angles.roll);
		_internalState.autoFlipTimer = CAR_AUTOFLIP_TIME * (absRoll / M_PI);
		_internalState.autoFlipTorqueScale = (angles.roll > 0) ? 1 : -1;
		_internalState.isAutoFlipping = true;

		_rigidBody.applyCentralImpulse(-GetUpDir() * CAR_AUTOFLIP_IMPULSE * UU_TO_BT * CAR_MASS_BT);
	}
}

void Car::_UpdateAutoFlipTorque(float tickTime) {
	using namespace RLConst;

	if (_internalState.isAutoFlipping) {
		if (_internalState.autoFlipTimer <= 0 || _internalState.isOnGround) {
			_internalState.isAutoFlipping = false;
			_internalState.autoFlipTimer = 0;
		} else {
			// Exact RL FlipCar: 1000 rad/s angular-velocity change capped immediately at 5.5 rad/s
			btVector3 angVel = _rigidBody.m_angularVelocity +
				GetForwardDir() * CAR_AUTOFLIP_ANGVEL_CHANGE * _internalState.autoFlipTorqueScale;
			if (angVel.length2() > CAR_MAX_ANG_SPEED * CAR_MAX_ANG_SPEED)
				angVel = angVel.normalized() * CAR_MAX_ANG_SPEED;
			_rigidBody.m_angularVelocity = angVel;

			_internalState.autoFlipTimer -= tickTime;
		}
	}
}

void Car::_UpdateAutoRoll(float tickTime, const MutatorConfig& mutatorConfig, int numWheelsOnWorld) {
	using namespace RLConst;

	btVector3 groundUpDir;
	if (numWheelsOnWorld > 0) {
		groundUpDir = _bulletVehicle.getUpwardsDirFromWheelContacts();
	} else {
		groundUpDir = _internalState.worldContact.contactNormal;
	}

	btVector3 groundDownDir = -groundUpDir;

	btVector3
		forwardDir = GetForwardDir(),
		rightDir = GetRightDir();

	btVector3
		crossRightDir = groundUpDir.cross(forwardDir),
		crossForwardDir = groundDownDir.cross(crossRightDir);

	float
		rightTorqueFactor = 1 - RS_CLAMP(rightDir.dot(crossRightDir), 0, 1),
		forwardTorqueFactor = 1 - RS_CLAMP(forwardDir.dot(crossForwardDir), 0, 1);

	Vec
		torqueDirRight = forwardDir * (rightDir.dot(groundUpDir) >= 0 ? -1 : 1),
		torqueDirForward = rightDir * (forwardDir.dot(groundUpDir) >= 0 ? 1 : -1);

	Vec torqueRight = torqueDirRight * rightTorqueFactor;
	Vec torqueForward = torqueDirForward * forwardTorqueFactor;

	_rigidBody.applyCentralForce(groundDownDir * RLConst::CAR_AUTOROLL_FORCE * UU_TO_BT * CAR_MASS_BT);
	_rigidBody.applyTorque(_rigidBody.m_invInertiaTensorWorld.inverse() * (torqueForward + torqueRight) * RLConst::CAR_AUTOROLL_TORQUE);
}

RS_NS_END
