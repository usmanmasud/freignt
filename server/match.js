import { cityByName } from './cities.js';

const rad = (d) => (d * Math.PI) / 180;
const ROAD_FACTOR = 1.25; // Roads are longer than the straight line; an estimate.
const NEARBY_KM = 60;

/** Straight-line distance between two city names, in km. */
export function straightKm(a, b) {
  const p = cityByName.get(a);
  const q = cityByName.get(b);
  const h =
    Math.sin(rad(q.lat - p.lat) / 2) ** 2 +
    Math.cos(rad(p.lat)) * Math.cos(rad(q.lat)) * Math.sin(rad(q.lng - p.lng) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

export const roadKm = (a, b) => Math.round((straightKm(a, b) * ROAD_FACTOR) / 5) * 5;

/**
 * Can a truck driving origin -> destination also carry pickup -> drop?
 * Returns the extra road km that takes, or null when it is too far off route.
 * Travelling the wrong way always costs a large detour, so direction is covered.
 */
export function detourKm(origin, destination, pickup, drop) {
  const base = straightKm(origin, destination);
  const extra = straightKm(origin, pickup) + straightKm(pickup, drop) + straightKm(drop, destination) - base;
  if (extra > Math.max(NEARBY_KM, base * 0.15)) return null;
  return Math.max(0, Math.round((extra * ROAD_FACTOR) / 5) * 5);
}

export const isNear = (a, b) => straightKm(a, b) <= NEARBY_KM;
