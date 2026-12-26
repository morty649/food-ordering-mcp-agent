import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Loader2,
  Minus,
  Package,
  Plus,
  ShoppingBag,
  Trash2,
  XCircle,
} from 'lucide-react';
import { api } from '../api';
import {
  formatINR,
  isOrderCancellable,
  isOrderTerminal,
  ORDER_STEPS,
} from '../constants';
import type { Cart, Order, OrderPreview } from '../types';

interface Props {
  cart: Cart | null;
  orders: Order[];
  activeOrderId: string | null;
  onSelectActiveOrder: (orderId: string | null) => void;
  onCartChange: (cart: Cart) => void;
  onPreviewCreated: (preview: OrderPreview) => void;
  onOrderUpdated: (order: Order) => void;
}

export const CartAndOrders: React.FC<Props> = ({
  cart,
  orders,
  activeOrderId,
  onSelectActiveOrder,
  onCartChange,
  onPreviewCreated,
  onOrderUpdated,
}) => {
  const [busyDishId, setBusyDishId] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [streamConnected, setStreamConnected] = useState(false);

  const activeOrder =
    orders.find((o) => o.id === activeOrderId) ||
    orders.find((o) => !isOrderTerminal(o.status)) ||
    orders[0] ||
    null;

  // Live SSE tracker via fetch() + ReadableStream (NOT EventSource!)
  useEffect(() => {
    if (!activeOrder || isOrderTerminal(activeOrder.status)) {
      setStreamConnected(false);
      return;
    }

    const controller = new AbortController();
    let active = true;
    setStreamConnected(true);

    api
      .streamOrder(
        activeOrder.id,
        (evt) => {
          if (!active) return;
          if (evt.event === 'error') {
            setStreamConnected(false);
            return;
          }
          const payload = evt.data as Record<string, unknown> | null;
          if (!payload || typeof payload !== 'object') return;
          const orderData = (
            payload.order && typeof payload.order === 'object'
              ? payload.order
              : payload
          ) as Partial<Order>;
          if (orderData.status) {
            const merged: Order = {
              ...activeOrder,
              ...orderData,
              id: orderData.id || activeOrder.id,
            };
            onOrderUpdated(merged);
            if (isOrderTerminal(merged.status)) {
              setStreamConnected(false);
            }
          }
        },
        controller.signal,
      )
      .catch((err) => {
        if (active && !(err instanceof DOMException && err.name === 'AbortError')) {
          setStreamConnected(false);
        }
      })
      .finally(() => {
        if (active) setStreamConnected(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
    // Reconnect only when the active order ID changes or transitions between terminal/non-terminal
  }, [activeOrder?.id, activeOrder?.status === 'DELIVERED' || activeOrder?.status === 'CANCELLED']);

  const handleQty = async (dishId: string, newQty: number) => {
    setBusyDishId(dishId);
    setError(null);
    try {
      const res =
        newQty <= 0 ? await api.removeCartItem(dishId) : await api.updateCartItem(dishId, newQty);
      if (res.cart) {
        onCartChange(res.cart);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update cart');
    } finally {
      setBusyDishId(null);
    }
  };

  const handleClear = async () => {
    setClearing(true);
    setError(null);
    try {
      const res = await api.clearCart();
      if (res.cart) {
        onCartChange(res.cart);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to clear cart');
    } finally {
      setClearing(false);
    }
  };

  const handlePreview = async () => {
    setPreviewing(true);
    setError(null);
    try {
      const preview = await api.previewOrder();
      if (preview.blocked) {
        setError(preview.reason || 'Preview blocked by safety checks.');
        return;
      }
      onPreviewCreated(preview);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not preview order');
    } finally {
      setPreviewing(false);
    }
  };

  const handleCancelOrder = async (orderId: string) => {
    setCancellingId(orderId);
    setError(null);
    try {
      const res = await api.cancelOrder(orderId);
      if (res.order) {
        onOrderUpdated(res.order);
      } else {
        const refreshed = await api.getOrder(orderId);
        if (refreshed.order) onOrderUpdated(refreshed.order);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not cancel order');
    } finally {
      setCancellingId(null);
    }
  };

  const items = cart?.items || [];
  const activeStepIdx = activeOrder
    ? ORDER_STEPS.findIndex((s) => s.key === activeOrder.status)
    : -1;
  const cartTotal = cart?.total ?? cart?.subtotal ?? 0;
  const gatePct = Math.min(100, Math.round((cartTotal / 2000) * 100));

  return (
    <div className="flex flex-col h-full bg-[#FBF5E8] overflow-y-auto">
      {/* Error toast */}
      {error && (
        <div className="mx-3 mt-3 rounded-lg bg-[#FFF0ED] border-[1.5px] border-[#D9381E] px-3 py-2 text-[11px] font-bold text-[#B92D17] flex items-start justify-between gap-2">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="text-[#D9381E] hover:opacity-70 cursor-pointer shrink-0"
          >
            ✕
          </button>
        </div>
      )}

      {/* Kitchen Slip (Live Cart) */}
      <section className="p-4 border-b-2 border-[#1E1815]">
        <div className="flex items-center justify-between gap-2 mb-3">
          <div className="flex items-center gap-2">
            <ShoppingBag className="h-4 w-4 text-[#D9381E]" />
            <h2 className="font-mono text-[11px] font-bold uppercase tracking-widest text-[#1E1815]">
              The Kitchen Slip
            </h2>
            {items.length > 0 && (
              <span className="rounded bg-[#F2B705] border border-[#1E1815] text-[#1E1815] px-1.5 py-0.5 font-mono-num text-[10px] font-bold">
                {cart?.item_count ?? items.reduce((s, i) => s + i.quantity, 0)}
              </span>
            )}
          </div>
          {items.length > 0 && (
            <button
              type="button"
              disabled={clearing}
              onClick={handleClear}
              className="font-mono text-[10px] font-bold uppercase text-[#6B5E54] hover:text-[#D9381E] flex items-center gap-1 cursor-pointer disabled:opacity-50"
            >
              <Trash2 className="h-3 w-3" />
              Clear
            </button>
          )}
        </div>

        {items.length === 0 ? (
          <div className="rounded-xl border-2 border-dashed border-[#1E1815]/30 bg-[#FFFDF7] px-4 py-6 text-center">
            <p className="font-display text-sm font-bold text-[#1E1815]">Empty tiffin slip</p>
            <p className="text-[11px] text-[#6B5E54] mt-1">
              Order from The Counter or pick a dish from Menu Zine.
            </p>
          </div>
        ) : (
          <div className="receipt-edge">
            <div className="rounded-t-xl border-2 border-b-0 border-[#1E1815] bg-[#FFFDF7] p-3.5 space-y-3">
              <div className="flex items-center justify-between gap-2 text-xs pb-2 border-b border-dashed border-[#1E1815]/30">
                <span className="font-display font-bold text-[#1E1815] truncate">
                  {cart?.restaurant_name || cart?.restaurant_id}
                </span>
                {cart?.eta_minutes != null && (
                  <span
                    className="inline-flex items-center gap-1 rounded bg-[#F2E7D3] border border-[#1E1815] px-1.5 py-0.5 font-mono-num text-[10px] font-bold text-[#1E1815] shrink-0"
                    title="Estimated total prep + delivery time for items in cart"
                  >
                    <Clock className="h-3 w-3 text-[#D9381E]" />
                    ~{Math.round(cart.eta_minutes)}m
                  </span>
                )}
              </div>

              <ul className="space-y-2">
                {items.map((item) => {
                  const busy = busyDishId === item.dish_id;
                  return (
                    <li
                      key={item.dish_id}
                      className="flex items-center justify-between gap-2 pb-2 border-b border-dashed border-[#1E1815]/20 last:border-b-0 last:pb-0"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`fssai-mark ${
                              item.veg_type === 'nonveg'
                                ? 'fssai-nonveg'
                                : item.veg_type === 'egg'
                                  ? 'fssai-egg'
                                  : 'fssai-veg'
                            }`}
                          />
                          <span className="text-xs font-bold text-[#1E1815] truncate">
                            {item.name}
                          </span>
                        </div>
                        <div className="font-mono-num text-[10px] text-[#6B5E54] mt-0.5 pl-5">
                          {formatINR(item.unit_price)} · {item.dish_id}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <div className="inline-flex items-center rounded border-[1.5px] border-[#1E1815] bg-[#F2E7D3]">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleQty(item.dish_id, item.quantity - 1)}
                            aria-label="Decrease quantity"
                            className="p-1 text-[#1E1815] hover:bg-[#F2B705] cursor-pointer disabled:opacity-40"
                          >
                            <Minus className="h-3 w-3" />
                          </button>
                          <span className="px-1.5 font-mono-num text-xs font-bold text-[#1E1815] min-w-[20px] text-center">
                            {busy ? '·' : item.quantity}
                          </span>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleQty(item.dish_id, item.quantity + 1)}
                            aria-label="Increase quantity"
                            className="p-1 text-[#1E1815] hover:bg-[#F2B705] cursor-pointer disabled:opacity-40"
                          >
                            <Plus className="h-3 w-3" />
                          </button>
                        </div>
                        <span className="font-mono-num text-xs font-bold text-[#1E1815] w-12 text-right">
                          {formatINR(item.line_total ?? item.unit_price * item.quantity)}
                        </span>
                      </div>
                    </li>
                  );
                })}
              </ul>

              {/* ₹2,000 Feast Gate meter */}
              <div className="space-y-1 pt-2 border-t-2 border-dashed border-[#1E1815]/40">
                <div className="flex justify-between font-mono text-[10px] font-bold">
                  <span className={cartTotal > 2000 ? 'text-[#D9381E]' : 'text-[#6B5E54]'}>
                    {cartTotal > 2000 ? 'BIG FEAST GATE ACTIVE' : '₹2K SAFETY GATE'}
                  </span>
                  <span className="font-mono-num text-[#1E1815]">
                    {formatINR(cartTotal)} / ₹2,000
                  </span>
                </div>
                <div className="h-2 rounded-full bg-[#F2E7D3] border border-[#1E1815] overflow-hidden">
                  <div
                    className={`h-full transition-all duration-300 ${
                      cartTotal > 2000 ? 'bg-[#D9381E]' : 'bg-[#1E7F5C]'
                    }`}
                    style={{ width: `${gatePct}%` }}
                  />
                </div>
              </div>

              <div className="font-mono text-xs space-y-1">
                <div className="flex justify-between text-[#6B5E54]">
                  <span>Delivery &amp; GST</span>
                  <span className="font-bold text-[#1E7F5C]">₹0 FREE</span>
                </div>
                <div className="flex justify-between text-sm font-bold text-[#1E1815] pt-1 border-t border-[#1E1815]/20">
                  <span>SUBTOTAL</span>
                  <span className="font-mono-num">{formatINR(cartTotal)}</span>
                </div>
              </div>

              <button
                type="button"
                disabled={previewing}
                onClick={handlePreview}
                className="zine-btn w-full rounded-lg bg-[#D9381E] hover:bg-[#B92D17] text-[#FFFDF7] font-extrabold text-xs uppercase tracking-wide py-2.5 flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                {previewing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Preview Kitchen Slip →
              </button>
            </div>
          </div>
        )}
      </section>

      {/* The Tiffin Rail (Live Order Tracker) */}
      <section className="p-4 border-b-2 border-[#1E1815]/20">
        <div className="flex items-center justify-between gap-2 mb-3">
          <div className="flex items-center gap-2">
            <Package className="h-4 w-4 text-[#D9381E]" />
            <h2 className="font-mono text-[11px] font-bold uppercase tracking-widest text-[#1E1815]">
              The Tiffin Rail
            </h2>
          </div>
          {streamConnected && activeOrder && !isOrderTerminal(activeOrder.status) && (
            <span className="inline-flex items-center gap-1 rounded bg-[#EAF6EE] border border-[#1E7F5C] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#1E7F5C] uppercase">
              <span className="h-1.5 w-1.5 rounded-full bg-[#1E7F5C] animate-pulse" />
              Live
            </span>
          )}
        </div>

        {!activeOrder ? (
          <p className="font-mono text-[11px] text-[#6B5E54]">No orders on the rail yet.</p>
        ) : (
          <div className="zine-card rounded-xl p-3 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="font-display text-sm font-bold text-[#1E1815] truncate">
                  {activeOrder.restaurant_name}
                </div>
                <div className="font-mono-num text-[10px] text-[#6B5E54]">
                  {activeOrder.id} · {formatINR(activeOrder.total)}
                </div>
              </div>
              <span
                className={`rounded border-[1.5px] border-[#1E1815] px-2 py-0.5 font-mono text-[9px] font-bold uppercase shrink-0 ${
                  activeOrder.status === 'DELIVERED'
                    ? 'bg-[#EAF6EE] text-[#1E7F5C]'
                    : activeOrder.status === 'CANCELLED'
                      ? 'bg-[#FFF0ED] text-[#D9381E]'
                      : 'bg-[#F2B705] text-[#1E1815]'
                }`}
              >
                {activeOrder.status.replace(/_/g, ' ')}
              </span>
            </div>

            {activeOrder.status === 'CANCELLED' ? (
              <div className="flex items-center gap-2 rounded-lg bg-[#FFF0ED] border-[1.5px] border-[#D9381E] px-2.5 py-2 text-[11px] font-bold text-[#B92D17]">
                <XCircle className="h-4 w-4 shrink-0" />
                This order was cancelled.
              </div>
            ) : (
              <ol className="space-y-1.5">
                {ORDER_STEPS.map((step, idx) => {
                  const done = activeStepIdx > idx || activeOrder.status === 'DELIVERED';
                  const current = activeStepIdx === idx && activeOrder.status !== 'DELIVERED';
                  return (
                    <li key={step.key} className="flex items-center gap-2.5">
                      <span
                        className={`h-4 w-4 rounded-full flex items-center justify-center shrink-0 border-[1.5px] border-[#1E1815] ${
                          done
                            ? 'bg-[#1E7F5C] text-[#FFFDF7]'
                            : current
                              ? 'bg-[#F2B705] text-[#1E1815]'
                              : 'bg-[#F2E7D3]'
                        }`}
                      >
                        {done ? (
                          <CheckCircle2 className="h-3 w-3" />
                        ) : current ? (
                          <span className="h-1.5 w-1.5 rounded-full bg-[#D9381E] animate-pulse" />
                        ) : null}
                      </span>
                      <span
                        className={`text-[11px] flex-1 ${
                          done || current ? 'font-bold text-[#1E1815]' : 'text-[#6B5E54]/70'
                        }`}
                      >
                        {step.label}
                      </span>
                      <span className="font-mono-num text-[10px] text-[#6B5E54]">{step.window}</span>
                    </li>
                  );
                })}
              </ol>
            )}

            {(activeOrder.can_cancel ?? isOrderCancellable(activeOrder.status)) &&
              !isOrderTerminal(activeOrder.status) && (
                <button
                  type="button"
                  disabled={cancellingId === activeOrder.id}
                  onClick={() => handleCancelOrder(activeOrder.id)}
                  className="zine-btn-sm w-full rounded-lg bg-[#FFF0ED] hover:bg-[#D9381E] hover:text-[#FFFDF7] text-[#D9381E] text-[11px] font-bold uppercase py-1.5 transition-colors flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  {cancellingId === activeOrder.id && (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  )}
                  Cancel Order
                </button>
              )}
          </div>
        )}
      </section>

      {/* Recent Past Orders */}
      {orders.length > 1 && (
        <section className="p-4">
          <h3 className="font-mono text-[10px] font-bold uppercase tracking-widest text-[#6B5E54] mb-2">
            Recent Slips ({orders.length})
          </h3>
          <ul className="space-y-1.5">
            {orders.map((o) => {
              const selected = activeOrder?.id === o.id;
              return (
                <li key={o.id}>
                  <button
                    type="button"
                    onClick={() => onSelectActiveOrder(o.id)}
                    className={`w-full rounded-lg border-[1.5px] px-3 py-2 text-left transition-colors cursor-pointer ${
                      selected
                        ? 'border-[#1E1815] bg-[#F2B705]/30 shadow-[2px_2px_0_#1E1815]'
                        : 'border-[#1E1815]/30 bg-[#FFFDF7] hover:border-[#1E1815]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-display text-xs font-bold text-[#1E1815] truncate">
                        {o.restaurant_name}
                      </span>
                      <span className="font-mono-num text-[11px] font-bold text-[#1E1815]">
                        {formatINR(o.total)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 mt-0.5 font-mono text-[10px]">
                      <span className="text-[#6B5E54]">{o.id}</span>
                      <span
                        className={`font-bold uppercase ${
                          o.status === 'DELIVERED'
                            ? 'text-[#1E7F5C]'
                            : o.status === 'CANCELLED'
                              ? 'text-[#D9381E]'
                              : 'text-[#C85A17]'
                        }`}
                      >
                        {o.status.replace(/_/g, ' ')}
                      </span>
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
};
