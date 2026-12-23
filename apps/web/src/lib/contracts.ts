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
