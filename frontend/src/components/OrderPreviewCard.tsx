import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Loader2,
  MapPin,
  Receipt,
  ShieldAlert,
} from 'lucide-react';
import { api } from '../api';
import { formatINR } from '../constants';
import type { Order, OrderPreview } from '../types';

interface Props {
  preview: OrderPreview;
  placedOrderId?: string | null;
  onOrderPlaced: (order: Order) => void;
}

export const OrderPreviewCard: React.FC<Props> = ({ preview, placedOrderId, onOrderPlaced }) => {
  const [step, setStep] = useState<'initial' | 'high_value_ready'>('initial');
  const [placing, setPlacing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [localOrderId, setLocalOrderId] = useState<string | null>(placedOrderId || null);

  const effectiveOrderId = placedOrderId || localOrderId;
  const needsTwoStep = Boolean(preview.requires_second_confirmation);

  const handlePlace = async (highValueConfirmed: boolean) => {
    setPlacing(true);
    setError(null);
    try {
      const res = await api.placeOrder({
        confirmation_id: preview.confirmation_id,
        delivery_address: preview.delivery_address,
        ...(highValueConfirmed ? { high_value_confirmed: true } : {}),
      });
      if (res.code === 'second_confirmation_required') {
        setError(res.reason || 'First confirmation recorded. Click Confirm again to place.');
        setStep('high_value_ready');
        return;
      }
      if (res.blocked || !res.order) {
        setError(res.reason || 'Order was blocked by safety checks.');
        return;
      }
      const orderObj: Order = res.order;
      setLocalOrderId(orderObj.id);
      onOrderPlaced(orderObj);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to place order');
    } finally {
      setPlacing(false);
    }
  };

  // Server-enforced 2-step handshake for orders > ₹2,000
  const handleStartHighValueReview = async () => {
    setPlacing(true);
    setError(null);
    try {
      const res = await api.placeOrder({
        confirmation_id: preview.confirmation_id,
        delivery_address: preview.delivery_address,
      });
      if (res.code === 'second_confirmation_required') {
        setStep('high_value_ready');
        return;
      }
      if (res.blocked || !res.order) {
        setError(res.reason || 'Order was blocked by safety checks.');
        return;
      }
      setLocalOrderId(res.order.id);
      onOrderPlaced(res.order);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (
        msg.toLowerCase().includes('second_confirmation') ||
        msg.toLowerCase().includes('above ₹2,000')
      ) {
        setStep('high_value_ready');
        return;
      }
      setError(msg || 'Failed to start high-value confirmation');
    } finally {
      setPlacing(false);
    }
  };

  return (
    <div className="mt-3 receipt-edge">
      <div className="rounded-t-xl border-2 border-b-0 border-[#1E1815] bg-[#FFFDF7] overflow-hidden">
        {/* Thermal receipt header */}
        <div className="px-4 py-2.5 bg-[#1E1815] text-[#FFFDF7] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Receipt className="h-4 w-4 text-[#F2B705] shrink-0" />
            <div className="min-w-0">
              <div className="font-mono text-[11px] font-bold uppercase tracking-wider truncate">
                Kitchen Slip · {preview.restaurant_name}
              </div>
              <div className="font-mono text-[9px] text-[#A89A8E] truncate">
                TOKEN: {preview.confirmation_id}
              </div>
            </div>
          </div>
          <span
            className="inline-flex items-center gap-1 rounded bg-[#F2B705] px-2 py-0.5 font-mono-num text-[10px] font-bold text-[#1E1815] shrink-0"
            title="Estimated total prep + delivery time for this order"
          >
            <Clock className="h-3 w-3" />
            ~{Math.round(preview.eta_minutes)}m
          </span>
        </div>

        <div className="p-4 space-y-3">
          {/* Badges */}
          {(preview.over_budget || needsTwoStep) && (
            <div className="flex flex-wrap gap-1.5">
              {preview.over_budget && (
                <span className="inline-flex items-center gap-1 rounded border-[1.5px] border-[#C85A17] bg-[#FFF1E6] px-2 py-0.5 font-mono text-[10px] font-bold text-[#9A3412] uppercase">
                  <AlertTriangle className="h-3 w-3" />
                  Over Budget{preview.budget != null ? ` (${formatINR(preview.budget)})` : ''}
                </span>
              )}
              {needsTwoStep && (
                <span className="inline-flex items-center gap-1 rounded border-[1.5px] border-[#D9381E] bg-[#FFF0ED] px-2 py-0.5 font-mono text-[10px] font-bold text-[#D9381E] uppercase">
                  <ShieldAlert className="h-3 w-3" />
                  Big Feast Gate (&gt; ₹2,000)
                </span>
              )}
            </div>
          )}

          {/* Itemized rows */}
          <ul className="divide-y divide-dashed divide-[#1E1815]/25">
            {preview.items.map((item) => (
              <li
                key={item.dish_id}
                className="flex items-center justify-between gap-3 py-1.5 text-xs"
              >
                <div className="min-w-0 flex items-center gap-2">
                  <span
                    className={`fssai-mark ${
                      item.veg_type === 'nonveg'
                        ? 'fssai-nonveg'
                        : item.veg_type === 'egg'
                          ? 'fssai-egg'
                          : 'fssai-veg'
                    }`}
                  />
                  <span className="font-mono-num font-bold text-[#1E1815]">{item.quantity}×</span>
                  <span className="font-semibold text-[#1E1815] truncate">{item.name}</span>
                  <span className="font-mono text-[10px] text-[#6B5E54] hidden sm:inline">
                    {item.dish_id}
                  </span>
                </div>
                <span className="font-mono-num font-bold text-[#1E1815] shrink-0">
                  {formatINR(item.line_total ?? item.unit_price * item.quantity)}
                </span>
              </li>
            ))}
          </ul>

          {/* Totals */}
          <div className="border-t-2 border-dashed border-[#1E1815]/40 pt-2.5 space-y-1 font-mono text-xs">
            <div className="flex justify-between text-[#6B5E54]">
              <span>Subtotal</span>
              <span className="font-mono-num">{formatINR(preview.subtotal)}</span>
            </div>
            <div className="flex justify-between text-[#6B5E54]">
              <span>Delivery Fee</span>
              <span className="font-bold text-[#1E7F5C]">
                {preview.delivery_fee ? formatINR(preview.delivery_fee) : '₹0 (FREE)'}
              </span>
            </div>
            <div className="flex justify-between text-[#6B5E54]">
              <span>GST</span>
              <span className="font-bold text-[#1E7F5C]">
                {preview.gst ? formatINR(preview.gst) : '₹0'}
              </span>
            </div>
            <div className="flex justify-between pt-2 mt-1 border-t-2 border-[#1E1815] text-sm font-bold text-[#1E1815]">
              <span>TOTAL</span>
              <span className="font-mono-num">{formatINR(preview.total)}</span>
            </div>
          </div>

          {/* Address */}
          <div className="flex items-start gap-2 text-xs font-medium text-[#6B5E54]">
            <MapPin className="h-3.5 w-3.5 text-[#D9381E] shrink-0 mt-0.5" />
            <span>{preview.delivery_address}</span>
          </div>

          {/* Allergen cleared stamp */}
          <div className="inline-flex items-center gap-1.5 rounded bg-[#EAF6EE] border border-[#1E7F5C]/40 px-2 py-0.5 font-mono text-[10px] font-bold text-[#1E7F5C] uppercase">
            ✓ Checked against your diet &amp; allergens
          </div>

          {/* Backend warnings */}
          {preview.warnings && preview.warnings.length > 0 && (
            <ul className="space-y-1">
              {preview.warnings.map((w, idx) => (
                <li
                  key={idx}
                  className="rounded border-[1.5px] border-[#C85A17] bg-[#FFF1E6] px-2.5 py-1.5 text-[11px] font-medium text-[#9A3412]"
                >
                  {w}
                </li>
              ))}
            </ul>
          )}

          {error && (
            <div className="rounded border-[1.5px] border-[#D9381E] bg-[#FFF0ED] px-3 py-2 text-xs font-bold text-[#B92D17]">
              {error}
            </div>
          )}

          {/* Action area */}
          {effectiveOrderId ? (
            <div className="animate-stamp inline-flex w-full items-center justify-center gap-2 rounded-lg border-2 border-[#1E7F5C] bg-[#EAF6EE] px-3 py-2.5 font-mono text-xs font-bold text-[#1E7F5C] uppercase">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              Order Fired · Tracking {effectiveOrderId}
            </div>
          ) : needsTwoStep ? (
            step === 'initial' ? (
              <button
                type="button"
                disabled={placing}
                onClick={handleStartHighValueReview}
                className="zine-btn w-full rounded-lg bg-[#F2B705] hover:bg-[#e5ac00] text-[#1E1815] font-extrabold text-xs uppercase tracking-wide py-2.5 flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                {placing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <AlertTriangle className="h-3.5 w-3.5" />
                )}
                Step 1: Review Big Feast (&gt; ₹2,000)
              </button>
            ) : (
              <div className="space-y-2">
                <p className="rounded-lg border-[1.5px] border-[#D9381E] bg-[#FFF0ED] px-2.5 py-1.5 text-[11px] font-bold text-[#9A3412]">
                  Step 2 required: confirm charging <strong>{formatINR(preview.total)}</strong> to{' '}
                  {preview.delivery_address}.
                </p>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={placing}
                    onClick={() => setStep('initial')}
                    className="zine-btn-sm rounded-lg bg-[#F2E7D3] px-3 py-2 text-xs font-bold text-[#1E1815] cursor-pointer"
                  >
                    Back
                  </button>
                  <button
                    type="button"
                    disabled={placing}
                    onClick={() => handlePlace(true)}
                    className="zine-btn flex-1 rounded-lg bg-[#D9381E] hover:bg-[#B92D17] text-[#FFFDF7] font-extrabold text-xs uppercase tracking-wide py-2.5 flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                  >
                    {placing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    Confirm &amp; Fire {formatINR(preview.total)}
                  </button>
                </div>
              </div>
            )
          ) : (
            <button
              type="button"
              disabled={placing}
              onClick={() => handlePlace(false)}
              className="zine-btn w-full rounded-lg bg-[#D9381E] hover:bg-[#B92D17] text-[#FFFDF7] font-extrabold text-xs uppercase tracking-wide py-2.5 flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
            >
              {placing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Confirm &amp; Fire Order · {formatINR(preview.total)}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
