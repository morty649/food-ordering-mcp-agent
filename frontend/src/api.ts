import type {
  AuthResponse,
  Cart,
  CartMutationResponse,
  MenuResponse,
  Order,
  OrderPreview,
  Restaurant,
  SafeAlternative,
  UserProfile,
} from './types';

const TOKEN_STORAGE_KEY = 'twiggy_genie_token';
const CONV_STORAGE_KEY = 'twiggy_genie_conv_id';

export function getStoredToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token: string | null): void {
  try {
    if (token) {
      localStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
      localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // ignore storage quota errors
  }
}

export function getStoredConversationId(): string | null {
  try {
    return localStorage.getItem(CONV_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredConversationId(convId: string | null): void {
  try {
    if (convId) {
      localStorage.setItem(CONV_STORAGE_KEY, convId);
    } else {
      localStorage.removeItem(CONV_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
}

export class ApiError extends Error {
  status: number;
  code?: string;
  blocked?: boolean;
  safeAlternatives?: SafeAlternative[];
  raw?: unknown;

  constructor(
    message: string,
    status: number,
    options?: {
      code?: string;
      blocked?: boolean;
      safeAlternatives?: SafeAlternative[];
      raw?: unknown;
    },
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = options?.code;
    this.blocked = options?.blocked;
    this.safeAlternatives = options?.safeAlternatives;
    this.raw = options?.raw;
  }
}

function extractError(status: number, data: unknown): ApiError {
  if (typeof data === 'object' && data !== null) {
    const d = data as Record<string, unknown>;
    const detail = d.detail;
    if (typeof detail === 'object' && detail !== null) {
      const det = detail as Record<string, unknown>;
      return new ApiError(
        String(det.reason || det.message || `Request failed (${status})`),
        status,
        {
          code: det.code ? String(det.code) : undefined,
          blocked: Boolean(det.blocked ?? d.blocked),
          safeAlternatives: Array.isArray(det.safe_alternatives)
            ? (det.safe_alternatives as SafeAlternative[])
            : undefined,
          raw: data,
        },
      );
    }
    const msg =
      (typeof d.reason === 'string' && d.reason) ||
      (typeof d.message === 'string' && d.message) ||
      (typeof d.error === 'string' && d.error) ||
      (typeof detail === 'string' && detail) ||
      `Request failed (${status})`;
    return new ApiError(msg, status, {
      code: typeof d.code === 'string' ? d.code : undefined,
      blocked: Boolean(d.blocked),
      safeAlternatives: Array.isArray(d.safe_alternatives)
        ? (d.safe_alternatives as SafeAlternative[])
        : undefined,
      raw: data,
    });
  }
  return new ApiError(
    typeof data === 'string' && data.trim() ? data : `Request failed (${status})`,
    status,
    { raw: data },
  );
}

async function requestJson<T>(
  path: string,
  options: RequestInit & { token?: string | null } = {},
): Promise<T> {
  const { token, headers, ...rest } = options;
  const authToken = token !== undefined ? token : getStoredToken();
  const reqHeaders: Record<string, string> = {
    Accept: 'application/json',
    ...(rest.body ? { 'Content-Type': 'application/json' } : {}),
    ...(headers as Record<string, string> | undefined),
  };
  if (authToken) {
    reqHeaders['Authorization'] = `Bearer ${authToken}`;
  }

  const res = await fetch(path, {
    ...rest,
    headers: reqHeaders,
  });

  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json')
    ? await res.json().catch(() => null)
    : await res.text().catch(() => null);

  if (!res.ok) {
    throw extractError(res.status, data);
  }
  return data as T;
}

export interface SSEEvent {
  event: string;
  data: unknown;
}

/**
 * Streams SSE events using fetch() + ReadableStream so we can attach
 * Authorization: Bearer headers (browser EventSource cannot send custom headers).
 */
export async function streamSSE(
  url: string,
  options: {
    method?: 'GET' | 'POST';
    body?: unknown;
    token?: string | null;
    signal?: AbortSignal;
    onEvent: (evt: SSEEvent) => void;
  },
): Promise<void> {
  const authToken = options.token !== undefined ? options.token : getStoredToken();
  const headers: Record<string, string> = {
    Accept: 'text/event-stream',
  };
  if (authToken) {
    headers['Authorization'] = `Bearer ${authToken}`;
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(url, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    signal: options.signal,
  });

  if (!res.ok) {
    const ct = res.headers.get('content-type') || '';
    const errData = ct.includes('application/json')
      ? await res.json().catch(() => null)
      : await res.text().catch(() => null);
    throw extractError(res.status, errData);
  }

  if (!res.body) {
    throw new Error('Streaming response body unavailable');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const dispatchBlock = (rawBlock: string) => {
    const lines = rawBlock.split('\n');
    let eventName = 'message';
    const dataLines: string[] = [];

    for (const line of lines) {
      if (!line || line.startsWith(':')) {
        // comment / heartbeat (:ping)
        continue;
      }
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim() || 'message';
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }

    if (dataLines.length === 0) return;
    const rawData = dataLines.join('\n');
    let parsed: unknown = rawData;
    try {
      parsed = JSON.parse(rawData);
    } catch {
      // keep raw text
    }
    options.onEvent({ event: eventName, data: parsed });
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');

      let boundary = buffer.indexOf('\n\n');
      while (boundary !== -1) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        if (block.trim()) {
          dispatchBlock(block);
        }
        boundary = buffer.indexOf('\n\n');
      }
    }
    // Flush any remaining block
    const remainder = (buffer + decoder.decode()).trim();
    if (remainder) {
      dispatchBlock(remainder);
    }
  } finally {
    reader.releaseLock();
  }
}

export const api = {
  health: () => requestJson<{ status: string }>('/api/health', { token: null }),

  signup: (payload: {
    email: string;
    password: string;
    name?: string;
    diet?: string;
    allergens?: string[];
    city?: string;
    budget?: number | null;
    delivery_address?: string;
  }) =>
    requestJson<AuthResponse>('/api/auth/signup', {
      method: 'POST',
      token: null,
      body: JSON.stringify(payload),
    }),

  login: (payload: { email: string; password: string }) =>
    requestJson<AuthResponse>('/api/auth/login', {
      method: 'POST',
      token: null,
      body: JSON.stringify(payload),
    }),

  evalToken: (payload: {
    diet: string;
    allergens: string[];
    city?: string | null;
    budget?: number | null;
    delivery_address?: string;
  }) =>
    requestJson<{ token: string; user_id: string; profile: UserProfile }>('/api/eval/token', {
      method: 'POST',
      token: null,
      body: JSON.stringify(payload),
    }),

  getProfile: (token?: string | null) =>
    requestJson<UserProfile>('/api/profile', { token }),

  updateProfile: (payload: Partial<Pick<UserProfile, 'name' | 'diet' | 'allergens' | 'city' | 'budget' | 'delivery_address'>>) =>
    requestJson<UserProfile>('/api/profile', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  listRestaurants: (params?: {
    city?: string;
    cuisine?: string;
    query?: string;
    only_open?: boolean;
    limit?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.city) qs.set('city', params.city);
    if (params?.cuisine) qs.set('cuisine', params.cuisine);
    if (params?.query) qs.set('query', params.query);
    if (params?.only_open !== undefined) qs.set('only_open', String(params.only_open));
    if (params?.limit) qs.set('limit', String(params.limit));
    const q = qs.toString();
    return requestJson<{ restaurants?: Restaurant[]; items?: Restaurant[] } | Restaurant[]>(
      `/api/restaurants${q ? `?${q}` : ''}`,
    );
  },

  getMenu: (restaurantId: string) =>
    requestJson<MenuResponse>(`/api/restaurants/${encodeURIComponent(restaurantId)}/menu`),

  getCart: () => requestJson<Cart>('/api/cart'),

  addToCart: (dish_id: string, quantity = 1) =>
    requestJson<CartMutationResponse>('/api/cart/items', {
      method: 'POST',
      body: JSON.stringify({ dish_id, quantity }),
    }),

  updateCartItem: (dish_id: string, quantity: number) =>
    requestJson<CartMutationResponse>(`/api/cart/items/${encodeURIComponent(dish_id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ quantity }),
    }),

  removeCartItem: (dish_id: string) =>
    requestJson<CartMutationResponse>(`/api/cart/items/${encodeURIComponent(dish_id)}`, {
      method: 'DELETE',
    }),

  clearCart: () =>
    requestJson<CartMutationResponse>('/api/cart', {
      method: 'DELETE',
    }),

  previewOrder: (delivery_address?: string) =>
    requestJson<OrderPreview>('/api/cart/preview', {
      method: 'POST',
      body: JSON.stringify(delivery_address ? { delivery_address } : {}),
    }),

  placeOrder: (payload: {
    confirmation_id: string;
    delivery_address?: string;
    high_value_confirmed?: boolean;
  }) =>
    requestJson<{
      ok: boolean;
      order?: Order;
      blocked?: boolean;
      code?: string;
      reason?: string;
      confirmation_id?: string;
      total?: number;
      requires_second_confirmation?: boolean;
    }>('/api/orders/place', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listOrders: () => requestJson<{ ok: boolean; orders: Order[] }>('/api/orders'),

  getOrder: (orderId: string) =>
    requestJson<{ ok: boolean; order: Order }>(`/api/orders/${encodeURIComponent(orderId)}`),

  cancelOrder: (orderId: string) =>
    requestJson<{ ok: boolean; order: Order }>(`/api/orders/${encodeURIComponent(orderId)}/cancel`, {
      method: 'POST',
    }),

  streamOrder: (
    orderId: string,
    onEvent: (evt: SSEEvent) => void,
    signal?: AbortSignal,
  ) =>
    streamSSE(`/api/orders/${encodeURIComponent(orderId)}/stream`, {
      method: 'GET',
      signal,
      onEvent,
    }),

  streamChat: (
    payload: { message: string; conversation_id?: string | null },
    onEvent: (evt: SSEEvent) => void,
    signal?: AbortSignal,
  ) =>
    streamSSE('/api/chat', {
      method: 'POST',
      body: {
        message: payload.message,
        conversation_id: payload.conversation_id?.trim() || 'default',
      },
      signal,
      onEvent,
    }),

  getChatHistory: (conversation_id = 'default', limit = 50) =>
    requestJson<{
      ok: boolean;
      conversation_id: string;
      messages: Array<{
        id: number;
        conversation_id: string;
        role: 'user' | 'assistant' | 'system';
        content: string;
        metadata: Record<string, unknown>;
        created_at: string;
      }>;
    }>(`/api/chat/history?conversation_id=${encodeURIComponent(conversation_id)}&limit=${limit}`),

  voiceStt: async (
    audioBlob: Blob,
    languageCode = 'hi-IN',
  ): Promise<{ ok: boolean; transcript: string; detected_language_code?: string }> => {
    const authToken = getStoredToken();
    const res = await fetch(`/api/voice/stt?language_code=${encodeURIComponent(languageCode)}`, {
      method: 'POST',
      headers: {
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
        'Content-Type': audioBlob.type || 'audio/webm',
      },
      body: audioBlob,
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => null);
      throw extractError(res.status, errData);
    }
    return res.json();
  },

  voiceTts: async (text: string, language?: string): Promise<Blob> => {
    const authToken = getStoredToken();
    const res = await fetch('/api/voice/tts', {
      method: 'POST',
      headers: {
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ text, ...(language ? { language } : {}) }),
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => null);
      throw extractError(res.status, errData);
    }
    return res.blob();
  },

  getWeatherContext: (city?: string) =>
    requestJson<{
      ok: boolean;
      city: string;
      time_slot: string;
      ist_time: string;
      temp_c: number | null;
      condition: string | null;
      headline: string;
      cuisines: string[];
      vibe_prompt: string;
    }>(`/api/suggestions/context${city ? `?city=${encodeURIComponent(city)}` : ''}`),
};
