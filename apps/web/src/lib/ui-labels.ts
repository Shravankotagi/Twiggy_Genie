import type { CanonicalAllergen, DietType, OrderStatus } from '@/lib/contracts';

export const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'] as const;
export const DIETS: readonly DietType[] = ['veg', 'jain', 'eggetarian', 'nonveg'] as const;
export const ALLERGENS: readonly CanonicalAllergen[] = [
  'dairy',
  'gluten',
  'soy',
  'peanut',
  'tree_nut',
  'egg',
  'shellfish',
] as const;

export const DIET_LABELS: Record<DietType, string> = {
  veg: 'Pure Veg',
  jain: 'Jain Friendly',
  eggetarian: 'Eggetarian',
  nonveg: 'Non-Veg',
};

export const DIET_SHORT_LABELS: Record<DietType, string> = {
  veg: 'Pure Veg',
  jain: 'Jain',
  eggetarian: 'Egg',
  nonveg: 'Non-Veg',
};

export const ALLERGEN_LABELS: Record<CanonicalAllergen, string> = {
  dairy: 'Dairy',
  gluten: 'Gluten',
  soy: 'Soy',
  peanut: 'Peanuts',
  tree_nut: 'Tree Nuts',
  egg: 'Eggs',
  shellfish: 'Shellfish',
};

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  PLACED: 'Order Placed',
  ACCEPTED: 'Accepted',
  PREPARING: 'Preparing',
  OUT_FOR_DELIVERY: 'On the Way',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
};
