import { z } from 'zod';

export const SUPPORTED_CITIES = [
  'Bengaluru',
  'Mumbai',
  'Delhi',
  'Hyderabad',
  'Chennai',
  'Pune',
] as const;

export const citySchema = z.enum(SUPPORTED_CITIES);
export type CityName = z.infer<typeof citySchema>;

export interface CityDefaultLocation {
  city: CityName;
  address: string;
  lat: number;
  lng: number;
}

/**
 * Default delivery address and restaurant-centroid coordinates per supported city.
 * Used when signup omits coordinates or when POST /api/eval/token provisions a test user.
 */
export const CITY_DEFAULTS: Record<CityName, CityDefaultLocation> = {
  Bengaluru: {
    city: 'Bengaluru',
    address: 'MG Road, Central Bengaluru, Bengaluru 560001',
    lat: 12.96801,
    lng: 77.5871,
  },
  Mumbai: {
    city: 'Mumbai',
    address: 'Bandra Kurla Complex, Mumbai 400051',
    lat: 19.05897,
    lng: 72.87822,
  },
  Delhi: {
    city: 'Delhi',
    address: 'Connaught Place, New Delhi 110001',
    lat: 28.62248,
    lng: 77.21457,
  },
  Hyderabad: {
    city: 'Hyderabad',
    address: 'Banjara Hills Road No. 1, Hyderabad 500034',
    lat: 17.38923,
    lng: 78.48036,
  },
  Chennai: {
    city: 'Chennai',
    address: 'Nungambakkam High Road, Chennai 600034',
    lat: 13.06893,
    lng: 80.27467,
  },
  Pune: {
    city: 'Pune',
    address: 'Koregaon Park Lane 5, Pune 411001',
    lat: 18.51159,
    lng: 73.87447,
  },
};

const CITY_LOOKUP = new Map<string, CityName>(
  SUPPORTED_CITIES.map((city) => [city.toLowerCase(), city]),
);
CITY_LOOKUP.set('bangalore', 'Bengaluru');

/** Resolve a city string (case-insensitive) to canonical city defaults, or null if unsupported. */
export function resolveCityDefaults(rawCity: string): CityDefaultLocation | null {
  const canonical = CITY_LOOKUP.get(rawCity.trim().toLowerCase());
  if (!canonical) {
    return null;
  }
  return CITY_DEFAULTS[canonical];
}
