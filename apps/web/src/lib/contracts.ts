export type ConfirmAction = 'confirm' | 'confirm_high_value';

export type DietType = 'jain' | 'veg' | 'eggetarian' | 'nonveg';

export type CanonicalAllergen =
  | 'dairy'
  | 'gluten'
  | 'soy'
  | 'peanut'
  | 'tree_nut'
  | 'egg'
  | 'shellfish';

export type CityName = 'Bengaluru' | 'Mumbai' | 'Delhi' | 'Hyderabad' | 'Chennai' | 'Pune';

export interface ProfileResponse {
  userId: string;
  city: CityName;
  address: string;
  lat: number;
  lng: number;
  diet: DietType;
  allergens: CanonicalAllergen[];
  defaultBudgetPaise: number | null;
  updatedAt: string;
}

export interface TokenMetadata {
  id: string;
  name: string;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
}

export interface CartItemView {
  dishId: string;
  name: string;
  quantity: number;
  unitPricePaise: number;
  lineTotalPaise: number;
  prepMinutes: number;
  spiceLevel: number;
  addedByName?: string | null;
}

export interface CartView {
  cartId: string;
  restaurantId: string | null;
  restaurantName: string | null;
  version: number;
  items: CartItemView[];
  totalPaise: number;
  etaMinutes: number | null;
  effectiveDiet: DietType;
  effectiveAllergens: CanonicalAllergen[];
  maxTotalPaise: number | null;
  warnings: string[];
}

export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'CANCELLED';

export interface OrderEventView {
  id: string;
  status: OrderStatus;
  note: string | null;
  createdAt: string;
}

export interface OrderItemSnapshotView {
  dishId: string;
  name: string;
  quantity: number;
  unitPricePaise: number;
  lineTotalPaise: number;
}

export interface OrderResponse {
  id: string;
  userId: string;
  restaurantId: string;
  restaurantName: string;
  confirmationId: string;
  status: OrderStatus;
  totalPaise: number;
  etaMinutes: number;
  deliveryAddress: string;
  items: OrderItemSnapshotView[];
  createdAt: string;
  updatedAt: string;
  events: OrderEventView[];
}

export interface ToolTraceEntryDto {
  toolCallId: string;
  toolName: string;
  args: Record<string, unknown>;
  result?: unknown;
  error?: string;
}

export interface ChatMessageDto {
  id: string;
  threadId: string;
  role: 'user' | 'assistant';
  content: string;
  toolTrace: ToolTraceEntryDto[] | null;
  createdAt: string;
}

export interface ChatThreadDto {
  id: string;
  userId: string;
  title: string;
  pendingConfirmationId: string | null;
  pendingHighValue: boolean;
  highValueConfirmed: boolean;
  createdAt: string;
  updatedAt: string;
}

export type GroupSessionStatus = 'OPEN' | 'LOCKED' | 'CLOSED';

export interface GroupOrderHostView {
  sessionId: string;
  cartId: string;
  title: string;
  status: GroupSessionStatus;
  expiresAt: string;
  createdAt: string;
  shareToken?: string | null;
}

export interface GroupActiveOrderResponse {
  session: GroupOrderHostView | null;
}

export interface DishSummary {
  id: string;
  restaurantId: string;
  name: string;
  vegType: 'veg' | 'egg' | 'nonveg';
  jainFriendly: boolean;
  spiceLevel: number;
  allergens: CanonicalAllergen[];
  pricePaise: number;
  prepMinutes: number;
  rating: number;
}

export interface RestaurantSummary {
  id: string;
  name: string;
  city: CityName;
  cuisine: string;
  lat: number;
  lng: number;
  rating: number;
  openHours: string;
  isOpen: boolean;
  currentlyOpen: boolean;
  priceBand: number;
  etaMinutes: number;
  matchingDishes?: DishSummary[] | null;
}

export interface GetMenuResponse {
  restaurant: RestaurantSummary;
  dishes: DishSummary[];
  hiddenUnsafeCount: number;
}

export interface GroupOrderShareView {
  sessionId: string;
  title: string;
  status: GroupSessionStatus;
  expiresAt: string;
  city: CityName;
  diet: DietType;
  allergens: CanonicalAllergen[];
  cart: CartView;
  restaurants: RestaurantSummary[];
  menu: GetMenuResponse | null;
}

export type TimeSlot = 'morning' | 'afternoon' | 'evening' | 'late_night';

export interface WeatherSuggestionCard {
  id: string;
  icon: string;
  title: string;
  subtitle: string;
  prompt: string;
  isRecommendedNow: boolean;
}

export interface WeatherSuggestionsResponse {
  city: CityName;
  timeSlot: TimeSlot;
  timeLabel: string;
  tempC: number;
  conditionCode: number;
  conditionLabel: string;
  weatherIcon: string;
  source: 'open-meteo' | 'fallback';
  suggestions: WeatherSuggestionCard[];
}
