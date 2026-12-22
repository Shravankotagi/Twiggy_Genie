const EARTH_RADIUS_KM = 6371;

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

/** Compute great-circle Haversine distance in kilometers between two coordinates. */
export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dLat = toRadians(lat2 - lat1);
  const dLng = toRadians(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_KM * c;
}

export interface EtaOptions {
  roadFactor?: number;
  speedKmh?: number;
}

/** Compute travel duration in whole minutes using road detour factor and average city speed. */
export function calculateTravelMinutes(distanceKm: number, options: EtaOptions = {}): number {
  const roadFactor = options.roadFactor ?? 1.3;
  const speedKmh = options.speedKmh ?? 20;
  if (distanceKm <= 0) {
    return 0;
  }
  return Math.max(1, Math.ceil(((distanceKm * roadFactor) / speedKmh) * 60));
}

/** Compute total delivery ETA = max prep_minutes of items + travel minutes. */
export function calculateEtaMinutes(
  maxPrepMinutes: number,
  userLat: number,
  userLng: number,
  restaurantLat: number,
  restaurantLng: number,
  options: EtaOptions = {},
): number {
  const km = haversineKm(userLat, userLng, restaurantLat, restaurantLng);
  return maxPrepMinutes + calculateTravelMinutes(km, options);
}
