import { T_ROAD_H, T_ROAD_V } from '../config.js';
import { isHighwayTile } from './grid.js';
import { PARKWAY, PRIMARY_X, PRIMARY_Y } from './plan.js';

// Which roads read as arterials. Paint only (ground art and the fold-out map): lanes, signals and traffic never read it.
// The parkway's south surface avenue mirrors the primary one on its north side, so both count.
export const ARTERIAL_Y = new Set([...PRIMARY_Y, ...(PARKWAY ? [PARKWAY.park + 1] : [])]);

// Is this road tile (of type t) part of a primary arterial? A junction counts when either of its axes is one. The
// Beltway's tracks are arterial-class by definition.
export const isArterialRoad = (tx, ty, t) =>
    isHighwayTile(tx, ty) ||
    (t === T_ROAD_H
        ? ARTERIAL_Y.has(ty)
        : t === T_ROAD_V
          ? PRIMARY_X.has(tx)
          : PRIMARY_X.has(tx) || ARTERIAL_Y.has(ty));
