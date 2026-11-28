#include "CarConfig.h"

RS_NS_START

// Default car-type config definitions

// For those confused about the hitbox numbers,
// as any Google search for car hitbox sizes will conflict with this:
// - They are all wrong. The values that Rocket League gives you
//   when you call the function GetLocalCollisionExtent() are
//   slightly larger than the actual values used in simulation.
//
// Why?
// - Idk lol.
//
// How do I know I'm right?
// -  The hitbox values I have produce a matching inertia matrix with real RL,
//    the ones everyone else uses/shares do not.

// Exact Psyonix published hitbox extents + 2.5 uu Bullet skin width (full float precision)
const static Vec HITBOX_SIZES[7] = { 
	{ 118.00738f + 2.5f, 84.19941f + 2.5f,  36.159073f + 2.5f }, // OCTANE
	{ 127.92678f + 2.5f, 83.27995f + 2.5f,  31.3f + 2.5f      }, // DOMINUS
	{ 128.81978f + 2.5f, 84.670364f + 2.5f, 29.394402f + 2.5f }, // PLANK
	{ 131.49236f + 2.5f, 80.521f + 2.5f,    30.3f + 2.5f      }, // BREAKOUT
	{ 127.01919f + 2.5f, 82.18787f + 2.5f,  34.159073f + 2.5f }, // HYBRID
	{ 120.72023f + 2.5f, 76.71031f + 2.5f,  41.659073f + 2.5f }, // MERC

	{ 118.00738f + 2.5f, 84.19941f + 2.5f,  36.159073f + 2.5f }  // PSYCLOPS
};

const static Vec HITBOX_OFFSETS[7] = { 
	{ 13.87566f, 0, 20.754988f }, 
	{ 9.f,       0, 15.75f     },	
	{ 9.008572f, 0, 12.0942f   },
	{ 12.5f,     0, 11.75f     },
	{ 13.87566f, 0, 20.754988f },
	{ 11.37566f, 0, 21.504988f },

	{ 13.87566f, 0, 15.00499f  }
};

constexpr float FRONT_WHEEL_RADS[7] = {
	12.50f, 12.00f, 12.50f, 13.50f, 12.50f, 15.00f, 
	12.50f
};

constexpr float BACK_WHEEL_RADS[7] = {
	15.00f, 13.50f, 17.00f, 15.00f, 15.00f, 15.00f, 
	15.00f
};

constexpr float FRONT_WHEEL_SUS_REST[7] = {
	38.75499f, 33.95f, 31.9242f, 29.7f, 38.75499f, 39.50499f, 
	33.00499f
};

constexpr float BACK_WHEEL_SUS_REST[7] = {
	37.054989f, 33.85f, 27.9242f, 29.66f, 37.054989f, 39.104988f, 
	31.304989f
};

const static Vec FRONT_WHEELS_OFFSET[7] = { 
	{ 51.25f, 25.90f,      20.754988f }, 
	{ 50.30f, 31.10f,      15.75f     },
	{ 49.97f, 27.799904f,  12.0942f   },
	{ 51.50f, 26.67f,      11.75f     },
	{ 51.25f, 25.90f,      20.754988f },
	{ 51.25f, 25.90f,      21.504988f },

	{ 51.25f, 5.000f,      15.00499f  },
};

const static Vec BACK_WHEELS_OFFSET[7] = { 
	{ -33.75f, 29.50f,     20.754988f }, 
	{ -34.75f, 33.00f,     15.75f     },
	{ -35.43f, 20.280005f, 12.0942f   },
	{ -35.75f, 35.00f,     11.75f     },
	{ -34.00f, 29.50f,     20.754988f },
	{ -33.75f, 29.50f,     21.504988f },

	{ -34.25f, 29.50f,     15.00499f  },
};

// Using a macro here for convenience
#define MAKE_CAR_CONFIG(name, index, threeWheels) \
	const CarConfig CAR_CONFIG_##name = { \
		HITBOX_SIZES[index],   \
		HITBOX_OFFSETS[index], \
		{ FRONT_WHEEL_RADS[index], FRONT_WHEEL_SUS_REST[index], FRONT_WHEELS_OFFSET[index] }, \
		{ BACK_WHEEL_RADS[index], BACK_WHEEL_SUS_REST[index], BACK_WHEELS_OFFSET[index] },    \
		threeWheels \
	}

MAKE_CAR_CONFIG(OCTANE, 0, false);
MAKE_CAR_CONFIG(DOMINUS, 1, false);
MAKE_CAR_CONFIG(PLANK, 2, false);
MAKE_CAR_CONFIG(BREAKOUT, 3, false);
MAKE_CAR_CONFIG(HYBRID, 4, false);
MAKE_CAR_CONFIG(MERC, 5, false);
MAKE_CAR_CONFIG(PSYCLOPS, 6, true);

RS_NS_END