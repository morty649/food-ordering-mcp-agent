export type Diet = 'veg' | 'jain' | 'eggetarian' | 'nonveg';

export interface UserProfile {
  id: string;
  email: string;
  name?: string;
  diet: Diet;
  allergens: string[];
  city: string;
  budget: number | null;
  delivery_address: string;
  lat?: number | null;
  lng?: number | null;
  is_eval?: boolean;
}

export interface AuthResponse {
  token: string;
  user: UserProfile;
}

export interface Restaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
  distance_km?: number | null;
  eta_minutes?: number | null;
  qualifying_dish_count?: number | null;
  min_price?: number | null;
}

export interface Dish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export interface MenuResponse {
  ok?: boolean;
  restaurant: Restaurant;
  dishes: Dish[];
  total_dishes: number;
  applied_filters?: Record<string, unknown>;
}

export interface CartItem {
  dish_id: string;
  name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  quantity: number;
  unit_price: number;
  line_total: number;
  prep_minutes: number;
}

export interface Cart {
  ok?: boolean;
  restaurant_id: string | null;
  restaurant_name: string | null;
  restaurant_city?: string | null;
  restaurant_is_open?: boolean | null;
  items: CartItem[];
  item_count: number;
  subtotal: number;
  delivery_fee: number;
  gst: number;
  total: number;
  eta_minutes: number | null;
  distance_km?: number | null;
}

export interface CartMutationResponse {
  ok: boolean;
  blocked?: boolean;
  code?: string;
  reason?: string;
  safe_alternatives?: SafeAlternative[];
  added?: CartItem;
  cart: Cart;
}

export interface SafeAlternative {
  dish_id: string;
  name: string;
  restaurant_id?: string;
  restaurant_name?: string;
  price: number;
  veg_type?: string;
  spice_level?: number;
}

export interface OrderPreview {
  ok: boolean;
  blocked?: boolean;
  code?: string;
  reason?: string;
  confirmation_id: string;
  cart_hash?: string;
  restaurant_id: string;
  restaurant_name: string;
  items: CartItem[];
  subtotal: number;
  delivery_fee: number;
  gst: number;
  total: number;
  eta_minutes: number;
  distance_km?: number | null;
  delivery_address: string;
  budget?: number | null;
  over_budget: boolean;
  requires_second_confirmation: boolean;
  expires_at?: string;
  warnings?: string[];
  safe_alternatives?: SafeAlternative[];
}

export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'CANCELLED';

export interface Order {
  id: string;
  restaurant_id: string;
  restaurant_name: string;
  confirmation_id?: string;
  status: OrderStatus;
  can_cancel: boolean;
  delivery_address: string;
  subtotal: number;
  delivery_fee: number;
  gst: number;
  total: number;
  eta_minutes: number;
  items: CartItem[];
  placed_at: string;
  cancelled_at?: string | null;
  elapsed_seconds?: number;
}

export interface SecurityWarning {
  id: string;
  tool?: string;
  source?: string;
  restaurant_id?: string;
  patterns: string[];
  message?: string;
  timestamp: string;
}

export interface ToolTraceEntry {
  id: string;
  call_id?: string;
  name: string;
  args: Record<string, unknown>;
  result?: unknown;
  status: 'pending' | 'ok' | 'blocked' | 'error';
  blocked?: boolean;
  code?: string;
  reason?: string;
  latency_ms?: number;
  injection_detected?: boolean;
  injection_patterns?: string[];
  timestamp: string;
}

export interface ChatDoneMeta {
  conversation_id?: string;
  models_used?: string[];
  latency_ms?: number;
  tool_calls?: number;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    total_tokens?: number;
  };
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  streaming?: boolean;
  error?: string | null;
  preview?: OrderPreview | null;
  previewPlacedOrderId?: string | null;
  securityWarnings?: SecurityWarning[];
  orderUpdate?: Order | null;
  meta?: ChatDoneMeta | null;
}

export interface ApiErrorPayload {
  ok?: boolean;
  blocked?: boolean;
  code?: string;
  reason?: string;
  detail?: string | { message?: string; reason?: string; code?: string; safe_alternatives?: SafeAlternative[] };
  safe_alternatives?: SafeAlternative[];
}
