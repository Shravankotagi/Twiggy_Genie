import { describe, expect, it } from 'vitest';
import {
  findAllergenConflicts,
  isDishAllowedForDiet,
  mergeAllergens,
  tightenDiet,
} from '../diet.js';
import { calculateEtaMinutes, calculateTravelMinutes, haversineKm } from '../eta.js';
import { getIstMinutesOfDay, isRestaurantOpenNow, isWithinOpenHours } from '../hours.js';

describe('diet and allergen domain rules', () => {
  it('enforces jain, veg, eggetarian, and nonveg rules', () => {
    expect(isDishAllowedForDiet({ vegType: 'veg', jainFriendly: true }, 'jain')).toBe(true);
    expect(isDishAllowedForDiet({ vegType: 'veg', jainFriendly: false }, 'jain')).toBe(false);
    expect(isDishAllowedForDiet({ vegType: 'egg', jainFriendly: false }, 'veg')).toBe(false);
    expect(isDishAllowedForDiet({ vegType: 'egg', jainFriendly: false }, 'eggetarian')).toBe(true);
    expect(isDishAllowedForDiet({ vegType: 'nonveg', jainFriendly: false }, 'eggetarian')).toBe(
      false,
    );
    expect(isDishAllowedForDiet({ vegType: 'nonveg', jainFriendly: false }, 'nonveg')).toBe(true);
  });

  it('tightens diet only and never loosens profile restrictions', () => {
    expect(tightenDiet('veg', 'nonveg')).toBe('veg');
    expect(tightenDiet('veg', 'eggetarian')).toBe('veg');
    expect(tightenDiet('veg', 'jain')).toBe('jain');
    expect(tightenDiet('nonveg', 'veg')).toBe('veg');
  });

  it('detects allergen conflicts including synonyms', () => {
    const merged = mergeAllergens(['dairy'], ['nuts']);
    expect(merged).toEqual(['dairy', 'peanut', 'tree_nut']);
    expect(findAllergenConflicts(['peanut', 'soy'], merged)).toEqual(['peanut']);
    expect(findAllergenConflicts(['tree_nut'], merged)).toEqual(['tree_nut']);
    expect(findAllergenConflicts(['soy'], merged)).toEqual([]);
  });
});

describe('ETA calculation', () => {
  it('computes haversine distance and ETA = max prep + travel', () => {
    const km = haversineKm(12.96801, 77.5871, 12.92857, 77.59342);
    expect(km).toBeGreaterThan(4);
    expect(km).toBeLessThan(5);
    const travel = calculateTravelMinutes(km, { roadFactor: 1.3, speedKmh: 20 });
    expect(travel).toBeGreaterThan(15);
    expect(calculateEtaMinutes(20, 12.96801, 77.5871, 12.92857, 77.59342)).toBe(20 + travel);
  });
});

describe('Asia/Kolkata opening hours including overnight windows', () => {
  it('evaluates overnight 18:00-02:00 hours in IST accurately', () => {
    // 14:00 UTC = 19:30 IST (open)
    const ist1930 = new Date('2026-12-23T14:00:00Z');
    expect(getIstMinutesOfDay(ist1930)).toBe(19 * 60 + 30);
    expect(isWithinOpenHours('18:00-02:00', ist1930)).toBe(true);

    // 20:00 UTC = 01:30 IST next day (open)
    const ist0130 = new Date('2026-12-23T20:00:00Z');
    expect(getIstMinutesOfDay(ist0130)).toBe(1 * 60 + 30);
    expect(isWithinOpenHours('18:00-02:00', ist0130)).toBe(true);

    // 20:30 UTC = 02:00 IST (closed at boundary)
    const ist0200 = new Date('2026-12-23T20:30:00Z');
    expect(isWithinOpenHours('18:00-02:00', ist0200)).toBe(false);

    // 04:30 UTC = 10:00 IST (closed for overnight restaurant, open for 10:00-23:00)
    const ist1000 = new Date('2026-12-23T04:30:00Z');
    expect(isWithinOpenHours('18:00-02:00', ist1000)).toBe(false);
    expect(isWithinOpenHours('10:00-23:00', ist1000)).toBe(true);
  });

  it('always blocks isOpen=false regardless of open_hours flag', () => {
    const ist1930 = new Date('2026-12-23T14:00:00Z');
    expect(isRestaurantOpenNow({ isOpen: false, openHours: '10:00-23:00' }, false, ist1930)).toBe(
      false,
    );
    expect(
      isRestaurantOpenNow(
        { isOpen: true, openHours: '10:00-23:00' },
        false,
        new Date('2026-12-23T21:00:00Z'),
      ),
    ).toBe(true);
  });
});
