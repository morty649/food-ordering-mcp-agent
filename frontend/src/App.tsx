import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity, Flame, Loader2, LogOut, MessageSquare, PanelLeftClose, PanelLeftOpen, ShoppingBag, Store, UserCog,
} from 'lucide-react';
import { api, ApiError, getStoredConversationId, getStoredToken, setStoredConversationId, setStoredToken } from './api';
import { AuthScreen } from './components/AuthScreen';
import { BrowseRestaurants } from './components/BrowseRestaurants';
import { CartAndOrders } from './components/CartAndOrders';
import { ChatPanel } from './components/ChatPanel';
import { ProfileModal } from './components/ProfileModal';
import { TracePanel } from './components/TracePanel';
import { formatAllergen, formatDietBadge } from './constants';
import type {
  Cart, ChatDoneMeta, ChatMessage, Order, OrderPreview, SecurityWarning, ToolTraceEntry, UserProfile,
} from './types';

type MobileTab = 'chat' | 'trace' | 'cart' | 'browse';

const CART_TOOLS = new Set(['add_to_cart', 'update_cart_item', 'remove_from_cart', 'clear_cart', 'place_order', 'cancel_order']);

const makeId = (prefix: string) => `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const asObj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
const toPatterns = (raw: unknown): string[] => (Array.isArray(raw) ? raw.map(String) : raw ? [String(raw)] : []);
const optStr = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

const toWarning = (w: Record<string, unknown>, id: string, timestamp: string): SecurityWarning => ({
  id,
  tool: w.tool ? String(w.tool) : undefined,
  source: w.source ? String(w.source) : undefined,
  restaurant_id: w.restaurant_id ? String(w.restaurant_id) : undefined,
  patterns: toPatterns(w.patterns ?? w.pattern),
  message: w.message ? String(w.message) : undefined,
  timestamp,
});

const patchById = (id: string, patch: Partial<ChatMessage> | ((m: ChatMessage) => ChatMessage)) => (prev: ChatMessage[]) =>
  prev.map((m) => (m.id === id ? (typeof patch === 'function' ? patch(m) : { ...m, ...patch }) : m));

export const App: React.FC = () => {
  const [token, setToken] = useState<string | null>(() => getStoredToken());
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [booting, setBooting] = useState<boolean>(Boolean(getStoredToken()));

  const [cart, setCart] = useState<Cart | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [activeOrderId, setActiveOrderId] = useState<string | null>(null);

  const [conversationId, setConversationId] = useState<string | null>(() => getStoredConversationId());
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [traces, setTraces] = useState<ToolTraceEntry[]>([]);
  const [warnings, setWarnings] = useState<SecurityWarning[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);

  const [showTraceDesktop, setShowTraceDesktop] = useState(false);
  const [showBrowseDesktop, setShowBrowseDesktop] = useState(false);
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [mobileTab, setMobileTab] = useState<MobileTab>('chat');

  const chatAbortRef = useRef<AbortController | null>(null);
  const pushedOrderStatusesRef = useRef<Set<string>>(new Set());

  const refreshCartAndOrders = useCallback(async () => {
    try {
      const [cartData, ordersData] = await Promise.all([
        api.getCart().catch(() => null),
        api.listOrders().catch(() => null),
      ]);
      if (cartData) setCart(cartData);
      if (ordersData) setOrders(ordersData.orders || []);
    } catch {
      // ignore transient errors during background refresh
    }
  }, []);

  // Boot session from stored token
  useEffect(() => {
    if (!token) return setBooting(false);
    let active = true;
    api
      .getProfile(token)
      .then((p) => {
        if (!active) return;
        setProfile(p);
        refreshCartAndOrders();
        api
          .getChatHistory(getStoredConversationId() || 'default', 50)
          .then((hist) => {
            if (!active || !hist.messages?.length) return;
            setMessages((prev) =>
              prev.length > 0
                ? prev
                : hist.messages
                    .filter((m) => m.role === 'user' || m.role === 'assistant')
                    .map((m) => ({
                      id: `hist_${m.id}`,
                      role: m.role as 'user' | 'assistant',
                      content: m.content,
                      timestamp: m.created_at,
                      preview:
                        m.metadata?.preview_card && typeof m.metadata.preview_card === 'object'
                          ? (m.metadata.preview_card as OrderPreview)
                          : null,
                      securityWarnings: Array.isArray(m.metadata?.security_warnings)
                        ? (m.metadata.security_warnings as Record<string, unknown>[]).map((w, i) =>
                            toWarning(w, `hist_w_${m.id}_${i}`, m.created_at),
                          )
                        : [],
                    })),
            );
          })
          .catch(() => {});
      })
      .catch((err) => {
        if (active && err instanceof ApiError && err.status === 401) {
          setStoredToken(null);
          setToken(null);
          setProfile(null);
        }
      })
      .finally(() => active && setBooting(false));
    return () => {
      active = false;
    };
  }, [token, refreshCartAndOrders]);

  const resetSession = (nextToken: string | null, nextProfile: UserProfile | null) => {
    setStoredToken(nextToken);
    setStoredConversationId(null);
    setToken(nextToken);
    setProfile(nextProfile);
    setConversationId(null);
    setMessages([]);
    setTraces([]);
    setWarnings([]);
    setCart(null);
    setOrders([]);
    setActiveOrderId(null);
    pushedOrderStatusesRef.current.clear();
  };

  const handleAuthenticated = (newToken: string, newProfile: UserProfile) => {
    resetSession(newToken, newProfile);
    setMobileTab('chat');
  };

  const handleLogout = () => {
    chatAbortRef.current?.abort();
    resetSession(null, null);
    setShowBrowseDesktop(false);
    setShowProfileModal(false);
  };

  const upsertOrder = useCallback((order: Order) => {
    setOrders((prev) => {
      const idx = prev.findIndex((o) => o.id === order.id);
      if (idx === -1) return [order, ...prev];
      const next = [...prev];
      next[idx] = { ...next[idx], ...order };
      return next;
    });
  }, []);

  const handleLiveOrderUpdate = useCallback(
    (order: Order) => {
      upsertOrder(order);
      if (!order.id || !order.status) return;
      const key = `${order.id}:${order.status}`;
      if (pushedOrderStatusesRef.current.has(key)) return;
      pushedOrderStatusesRef.current.add(key);
      setMessages((prev) => [
        ...prev,
        { id: makeId('ord'), role: 'assistant', content: '', timestamp: new Date().toISOString(), orderUpdate: order },
      ]);
    },
    [upsertOrder],
  );

  const handleOrderPlaced = useCallback(
    (order: Order, messageId?: string) => {
      handleLiveOrderUpdate(order);
      setActiveOrderId(order.id);
      if (messageId) setMessages(patchById(messageId, { previewPlacedOrderId: order.id }));
      refreshCartAndOrders();
    },
    [handleLiveOrderUpdate, refreshCartAndOrders],
  );

  const handlePreviewFromCart = useCallback((preview: OrderPreview) => {
    setMessages((prev) => [
      ...prev,
      {
        id: makeId('msg'),
        role: 'assistant',
        content: `Ready to place your order from **${preview.restaurant_name}**. Review the details below and click confirm.`,
        timestamp: new Date().toISOString(),
        preview,
      },
    ]);
    setMobileTab('chat');
  }, []);

  const handleSend = useCallback(
    async (text: string) => {
      if (isStreaming) return;
      const now = new Date().toISOString();
      const assistantId = makeId('a');
      setMessages((prev) => [
        ...prev,
        { id: makeId('u'), role: 'user', content: text, timestamp: now },
        { id: assistantId, role: 'assistant', content: '', timestamp: now, streaming: true, securityWarnings: [] },
      ]);
      setIsStreaming(true);

      const controller = new AbortController();
      chatAbortRef.current = controller;
      const callIdToTraceId = new Map<string, string>();
      let needsRefresh = false;

      try {
        await api.streamChat(
          { message: text, conversation_id: conversationId },
          (evt) => {
            const payload = asObj(evt.data);
            const name = String(payload.name ?? payload.tool ?? 'tool');

            switch (evt.event) {
              case 'text_delta': {
                const delta =
                  typeof evt.data === 'string' ? evt.data : String(payload.delta ?? payload.text ?? payload.content ?? '');
                if (delta) setMessages(patchById(assistantId, (m) => ({ ...m, content: m.content + delta })));
                break;
              }
              case 'tool_call': {
                const callId = payload.call_id ? String(payload.call_id) : makeId('call');
                const traceId = makeId('tr');
                callIdToTraceId.set(callId, traceId);
                const args = payload.args && typeof payload.args === 'object' ? asObj(payload.args) : asObj(payload.arguments);
                setTraces((prev) => [
                  { id: traceId, call_id: callId, name, args, status: 'pending', timestamp: new Date().toISOString() },
                  ...prev,
                ]);
                if (CART_TOOLS.has(name)) needsRefresh = true;
                break;
              }
              case 'tool_result': {
                const callId = payload.call_id ? String(payload.call_id) : '';
                const existingId = callId ? callIdToTraceId.get(callId) : undefined;
                const resBody = payload.result ?? payload.output ?? payload;
                const resObj = asObj(resBody);
                const blocked = Boolean(payload.blocked ?? resObj.blocked);
                const isError = !blocked && (Boolean(payload.error) || (resObj.ok === false && !resObj.blocked));
                const status = blocked ? 'blocked' : isError ? 'error' : 'ok';
                const code = optStr(payload.code) ?? optStr(resObj.code);
                const reason = optStr(payload.reason) ?? optStr(resObj.reason);
                const latency = typeof payload.latency_ms === 'number' ? payload.latency_ms : undefined;
                const injectionDetected = Boolean(payload.injection_detected ?? resObj.injection_detected);

                setTraces((prev) => {
                  const idx = existingId
                    ? prev.findIndex((t) => t.id === existingId)
                    : prev.findIndex((t) => t.name === name && t.status === 'pending');
                  const base: ToolTraceEntry =
                    idx === -1
                      ? { id: makeId('tr'), call_id: callId || undefined, name, args: {}, status, timestamp: new Date().toISOString() }
                      : prev[idx];
                  const updated: ToolTraceEntry = {
                    ...base,
                    result: resBody,
                    status,
                    blocked,
                    code,
                    reason,
                    latency_ms: latency ?? base.latency_ms,
                    injection_detected: injectionDetected || base.injection_detected,
                  };
                  if (idx === -1) return [updated, ...prev];
                  const next = [...prev];
                  next[idx] = updated;
                  return next;
                });

                if (name === 'preview_order' && resObj.confirmation_id && !resObj.blocked) {
                  setMessages(patchById(assistantId, { preview: resObj as unknown as OrderPreview }));
                }
                if (CART_TOOLS.has(name)) needsRefresh = true;
                break;
              }
              case 'security_warning': {
                const warning = toWarning(payload, makeId('warn'), new Date().toISOString());
                setWarnings((prev) => [warning, ...prev]);
                setMessages(
                  patchById(assistantId, (m) => ({ ...m, securityWarnings: [...(m.securityWarnings || []), warning] })),
                );
                setTraces((prev) => {
                  const idx = warning.tool ? prev.findIndex((t) => t.name === warning.tool) : 0;
                  if (idx < 0 || idx >= prev.length) return prev;
                  const next = [...prev];
                  next[idx] = { ...next[idx], injection_detected: true, injection_patterns: warning.patterns };
                  return next;
                });
                break;
              }
              case 'preview_card': {
                const card = (payload.preview && typeof payload.preview === 'object' ? payload.preview : payload) as unknown as OrderPreview;
                if (card?.confirmation_id) setMessages(patchById(assistantId, { preview: card }));
                break;
              }
              case 'order_update': {
                const order = (payload.order && typeof payload.order === 'object' ? payload.order : payload) as unknown as Order;
                if (order?.id) {
                  handleLiveOrderUpdate(order);
                  setActiveOrderId(order.id);
                  needsRefresh = true;
                }
                break;
              }
              case 'done': {
                const meta: ChatDoneMeta = {
                  conversation_id: optStr(payload.conversation_id),
                  models_used: Array.isArray(payload.models_used) ? payload.models_used.map(String) : undefined,
                  latency_ms: typeof payload.latency_ms === 'number' ? payload.latency_ms : undefined,
                  tool_calls:
                    typeof payload.tool_calls === 'number'
                      ? payload.tool_calls
                      : Array.isArray(payload.tool_calls)
                        ? payload.tool_calls.length
                        : undefined,
                  usage: payload.usage && typeof payload.usage === 'object' ? (payload.usage as ChatDoneMeta['usage']) : undefined,
                };
                if (meta.conversation_id) {
                  setConversationId(meta.conversation_id);
                  setStoredConversationId(meta.conversation_id);
                }
                setMessages(patchById(assistantId, { streaming: false, meta }));
                break;
              }
              case 'error': {
                const errMsg = String(payload.message ?? payload.error ?? payload.reason ?? evt.data ?? 'Chat error');
                setMessages(patchById(assistantId, { streaming: false, error: errMsg }));
                break;
              }
            }
          },
          controller.signal,
        );
      } catch (err) {
        if (!(err instanceof DOMException && err.name === 'AbortError')) {
          setMessages(patchById(assistantId, { streaming: false, error: err instanceof Error ? err.message : 'Streaming failed' }));
        }
      } finally {
        setIsStreaming(false);
        setMessages(patchById(assistantId, { streaming: false }));
        chatAbortRef.current = null;
        if (needsRefresh) refreshCartAndOrders();
      }
    },
    [conversationId, isStreaming, refreshCartAndOrders, handleLiveOrderUpdate],
  );

  const handleStop = () => chatAbortRef.current?.abort();

  const handleResetChat = () => {
    const freshId = makeId('conv');
    setConversationId(freshId);
    setStoredConversationId(freshId);
    setMessages([]);
    setTraces([]);
    setWarnings([]);
  };

  if (booting) {
    return (
      <div className="min-h-screen bg-[#F8F6F2] flex items-center justify-center">
        <div className="flex items-center gap-2.5 text-sm font-semibold text-slate-600">
          <Loader2 className="h-5 w-5 animate-spin text-[#FC8019]" />
          Loading Twiggy Genie...
        </div>
      </div>
    );
  }

  if (!token || !profile) return <AuthScreen onAuthenticated={handleAuthenticated} />;

  const cartCount = cart?.item_count ?? cart?.items?.reduce((s, i) => s + i.quantity, 0) ?? 0;

  const tracePanel = (
    <TracePanel traces={traces} warnings={warnings} onClear={() => { setTraces([]); setWarnings([]); }} />
  );

  const cartPanel = (
    <CartAndOrders
      cart={cart}
      orders={orders}
      activeOrderId={activeOrderId}
      onSelectActiveOrder={setActiveOrderId}
      onCartChange={setCart}
      onPreviewCreated={handlePreviewFromCart}
      onOrderUpdated={handleLiveOrderUpdate}
    />
  );

  const renderBrowse = (desktop: boolean) => (
    <BrowseRestaurants
      defaultCity={profile.city}
      onClose={desktop ? () => setShowBrowseDesktop(false) : undefined}
      onAskGenie={(prompt) => {
        if (desktop) setShowBrowseDesktop(false);
        else setMobileTab('chat');
        handleSend(prompt);
      }}
      onCartChange={setCart}
    />
  );

  const mobileTabs: { id: MobileTab; label: string; icon: typeof MessageSquare; badge: number }[] = [
    { id: 'chat', label: 'Chat', icon: MessageSquare, badge: 0 },
    { id: 'trace', label: 'Trace', icon: Activity, badge: warnings.length || traces.length },
    { id: 'cart', label: 'Cart', icon: ShoppingBag, badge: cartCount },
    { id: 'browse', label: 'Browse', icon: Store, badge: 0 },
  ];

  return (
    <div className="h-screen flex flex-col zine-grain overflow-hidden">
      <header className="h-14 shrink-0 bg-[#FFFDF7] border-b-2 border-[#1E1815] px-3 sm:px-4 flex items-center justify-between gap-2 z-20">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex items-center gap-2 shrink-0">
            <div className="h-8 w-8 rounded-lg bg-[#D9381E] border-[1.5px] border-[#1E1815] shadow-[2px_2px_0_#1E1815] text-[#FFFDF7] flex items-center justify-center -rotate-3">
              <Flame className="h-4 w-4" />
            </div>
            <span className="font-display text-lg font-black tracking-tight text-[#1E1815] hidden sm:inline">
              Twiggy <span className="italic text-[#D9381E]">Genie</span>
            </span>
          </div>

          <div className="hidden md:flex items-center gap-1.5 ml-2 min-w-0 overflow-hidden">
            <span className="inline-flex items-center gap-1.5 rounded-md bg-[#EAF6EE] border-[1.5px] border-[#1E1815] px-2 py-0.5 font-mono text-[10px] font-bold uppercase text-[#1E7F5C] shrink-0">
              <span
                className={`fssai-mark ${
                  profile.diet === 'nonveg'
                    ? 'fssai-nonveg'
                    : profile.diet === 'eggetarian'
                      ? 'fssai-egg'
                      : 'fssai-veg'
                }`}
              />
              {formatDietBadge(profile.diet)}
            </span>
            {profile.allergens.map((a) => (
              <span
                key={a}
                className="rounded-md bg-[#FFF0ED] border-[1.5px] border-[#1E1815] px-2 py-0.5 font-mono text-[10px] font-bold uppercase text-[#D9381E] shrink-0"
              >
                No {formatAllergen(a)}
              </span>
            ))}
            {profile.city && (
              <span className="rounded-md bg-[#F2E7D3] border-[1.5px] border-[#1E1815] px-2 py-0.5 font-mono text-[10px] font-bold uppercase text-[#1E1815] shrink-0">
                {profile.city}
              </span>
            )}
            {profile.budget != null && profile.budget > 0 && (
              <span className="rounded-md bg-[#FDF4E1] border-[1.5px] border-[#1E1815] px-2 py-0.5 font-mono-num text-[10px] font-bold text-[#1E1815] shrink-0">
                ≤ ₹{profile.budget}
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {warnings.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setShowTraceDesktop(true);
                setMobileTab('trace');
              }}
              className="hidden sm:inline-flex items-center gap-1 rounded-lg bg-[#F2B705] border-[1.5px] border-[#1E1815] shadow-[2px_2px_0_#1E1815] px-2.5 py-1 font-mono text-[10px] font-bold uppercase text-[#1E1815] cursor-pointer"
            >
              ⚠ {warnings.length} Blocked
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowTraceDesktop((v) => !v)}
            title={showTraceDesktop ? 'Hide Back of House MCP trace' : 'Open Back of House MCP trace'}
            className={`hidden lg:inline-flex items-center gap-1.5 rounded-lg border-[1.5px] border-[#1E1815] shadow-[2px_2px_0_#1E1815] px-2.5 py-1 font-mono text-[11px] font-bold uppercase transition-colors cursor-pointer ${
              showTraceDesktop
                ? 'bg-[#231D19] text-[#F2B705]'
                : 'bg-[#FFFDF7] text-[#1E1815] hover:bg-[#231D19] hover:text-[#FBF5E8]'
            }`}
          >
            {showTraceDesktop ? <PanelLeftClose className="h-3.5 w-3.5" /> : <PanelLeftOpen className="h-3.5 w-3.5" />}
            <span>Trace</span>
            <span className="rounded bg-[#F2B705] px-1 text-[10px] font-mono-num text-[#1E1815]">
              {traces.length}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setShowBrowseDesktop((v) => !v)}
            className={`hidden lg:inline-flex items-center gap-1.5 rounded-lg border-[1.5px] border-[#1E1815] shadow-[2px_2px_0_#1E1815] px-2.5 py-1 text-xs font-extrabold uppercase tracking-wide transition-colors cursor-pointer ${
              showBrowseDesktop
                ? 'bg-[#F2B705] text-[#1E1815]'
                : 'bg-[#FFFDF7] text-[#1E1815] hover:bg-[#F2E7D3]'
            }`}
          >
            <Store className="h-3.5 w-3.5" />
            Menu Zine
          </button>
          <button
            type="button"
            onClick={() => setShowProfileModal(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border-[1.5px] border-[#1E1815] shadow-[2px_2px_0_#1E1815] bg-[#FFFDF7] hover:bg-[#F2E7D3] px-2.5 py-1 text-xs font-extrabold text-[#1E1815] cursor-pointer"
          >
            <UserCog className="h-3.5 w-3.5 text-[#D9381E]" />
            <span className="hidden sm:inline">Profile</span>
          </button>
          <button
            type="button"
            onClick={handleLogout}
            title="Sign out"
            className="inline-flex items-center rounded-lg border-[1.5px] border-[#1E1815] bg-[#FFFDF7] hover:bg-[#FFF0ED] hover:text-[#D9381E] p-1.5 text-[#1E1815] cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5" />
          </button>
        </div>
      </header>

      <div className="flex-1 flex min-h-0 relative">
        <aside
          className={`${
            showTraceDesktop ? 'lg:w-[320px] xl:w-[350px] lg:flex' : 'lg:hidden'
          } hidden flex-col border-r-2 border-[#1E1815] shrink-0 min-h-0`}
        >
          {tracePanel}
        </aside>

        <main className={`flex-1 min-w-0 min-h-0 flex flex-col ${mobileTab === 'chat' ? 'flex' : 'hidden lg:flex'}`}>
          <ChatPanel
            profile={profile}
            messages={messages}
            isStreaming={isStreaming}
            onSend={handleSend}
            onStop={handleStop}
            onResetChat={handleResetChat}
            onOrderPlaced={handleOrderPlaced}
          />
        </main>

        <aside className="hidden lg:flex lg:w-[330px] xl:w-[360px] flex-col border-l-2 border-[#1E1815] shrink-0 min-h-0">
          {cartPanel}
        </aside>

        {showBrowseDesktop && (
          <div className="hidden lg:flex fixed inset-y-14 right-0 w-[400px] z-30 border-l-2 border-[#1E1815] shadow-[-6px_0_0_#1E1815] bg-[#FBF5E8] animate-fade-up">
            {renderBrowse(true)}
          </div>
        )}

        {mobileTab === 'trace' && <div className="lg:hidden flex-1 min-h-0 flex flex-col">{tracePanel}</div>}
        {mobileTab === 'cart' && <div className="lg:hidden flex-1 min-h-0 flex flex-col">{cartPanel}</div>}
        {mobileTab === 'browse' && <div className="lg:hidden flex-1 min-h-0 flex flex-col">{renderBrowse(false)}</div>}
      </div>

      <nav className="lg:hidden h-14 shrink-0 bg-[#FFFDF7] border-t-2 border-[#1E1815] grid grid-cols-4 z-20">
        {mobileTabs.map(({ id, label, icon: Icon, badge }) => (
          <button
            key={id}
            type="button"
            onClick={() => setMobileTab(id)}
            className={`flex flex-col items-center justify-center gap-0.5 font-mono text-[10px] font-bold uppercase relative cursor-pointer ${
              mobileTab === id ? 'bg-[#F2B705] text-[#1E1815]' : 'text-[#6B5E54]'
            }`}
          >
            <div className="relative">
              <Icon className="h-4 w-4" />
              {badge > 0 && (
                <span
                  className={`absolute -top-1.5 -right-2.5 min-w-[16px] h-[16px] rounded-full border border-[#1E1815] text-[9px] font-mono-num font-bold flex items-center justify-center px-1 ${
                    id === 'trace' && warnings.length > 0 ? 'bg-[#F2B705] text-[#1E1815]' : 'bg-[#D9381E] text-[#FFFDF7]'
                  }`}
                >
                  {badge}
                </span>
              )}
            </div>
            <span>{label}</span>
          </button>
        ))}
      </nav>

      <ProfileModal open={showProfileModal} profile={profile} onClose={() => setShowProfileModal(false)} onUpdated={setProfile} />
    </div>
  );
};

export default App;
