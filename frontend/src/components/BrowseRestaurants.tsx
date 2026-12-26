import React, { useEffect, useState } from 'react';
import {
  ChevronLeft,
  Clock,
  Flame,
  Loader2,
  MapPin,
  Plus,
  Search,
  Star,
  Store,
  X,
} from 'lucide-react';
import { api } from '../api';
import { CITY_OPTIONS, formatINR } from '../constants';
import type { Cart, Dish, Restaurant } from '../types';

interface Props {
  defaultCity?: string | null;
  onClose?: () => void;
  onAskGenie: (prompt: string) => void;
  onCartChange: (cart: Cart) => void;
}

export const BrowseRestaurants: React.FC<Props> = ({
  defaultCity,
  onClose,
  onAskGenie,
  onCartChange,
}) => {
  const [city, setCity] = useState<string>(defaultCity || '');
  const [query, setQuery] = useState('');
  const [restaurants, setRestaurants] = useState<Restaurant[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Menu drill-down
  const [selected, setSelected] = useState<Restaurant | null>(null);
  const [dishes, setDishes] = useState<Dish[]>([]);
  const [menuLoading, setMenuLoading] = useState(false);
  const [addingDish, setAddingDish] = useState<string | null>(null);
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    api
      .listRestaurants({
        city: city || undefined,
        query: query.trim() || undefined,
        only_open: false,
        limit: 60,
      })
      .then((res) => {
        if (!active) return;
        const list = Array.isArray(res) ? res : res.restaurants || res.items || [];
        setRestaurants(list);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Failed to load restaurants');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [city, query]);

  const openMenu = async (r: Restaurant) => {
    setSelected(r);
    setDishes([]);
    setMenuLoading(true);
    setToast(null);
    try {
      const res = await api.getMenu(r.id);
      setDishes(res.dishes || []);
    } catch (err) {
      setToast({
        type: 'err',
        text: err instanceof Error ? err.message : 'Could not load menu',
      });
    } finally {
      setMenuLoading(false);
    }
  };

  const handleAdd = async (dish: Dish) => {
    setAddingDish(dish.id);
    setToast(null);
    try {
      const res = await api.addToCart(dish.id, 1);
      if (res.blocked || !res.cart) {
        setToast({ type: 'err', text: res.reason || 'Dish blocked by safety rules.' });
        return;
      }
      onCartChange(res.cart);
      setToast({ type: 'ok', text: `Added ${dish.name} to cart` });
    } catch (err) {
      setToast({
        type: 'err',
        text: err instanceof Error ? err.message : 'Could not add dish',
      });
    } finally {
      setAddingDish(null);
    }
  };

  return (
    <div className="flex flex-col h-full bg-[#FFFDF7]">
      <div className="px-4 py-3 border-b border-[#1E1815] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          {selected ? (
            <button
              type="button"
              onClick={() => {
                setSelected(null);
                setToast(null);
              }}
              className="rounded-lg p-1 text-[#6B5E54] hover:bg-slate-100 cursor-pointer"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
          ) : (
            <Store className="h-4 w-4 text-[#D9381E]" />
          )}
          <h2 className="text-xs font-bold uppercase tracking-wider text-[#1E1815] truncate">
            {selected ? selected.name : 'Menu Zine Restaurants'}
          </h2>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-[#6B5E54] hover:text-[#1E1815] hover:bg-slate-100 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {!selected ? (
        <>
          <div className="p-3 border-b border-[#1E1815] space-y-2 shrink-0">
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-[#6B5E54] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search name or cuisine..."
                className="w-full rounded-xl border border-[#1E1815] bg-[#F2E7D3] pl-8 pr-3 py-1.5 text-xs focus:border-[#D9381E] focus:bg-[#FFFDF7] focus:outline-none"
              />
            </div>
            <div className="flex gap-1.5 overflow-x-auto pb-0.5">
              <button
                type="button"
                onClick={() => setCity('')}
                className={`rounded-full px-2.5 py-1 text-[11px] font-medium shrink-0 border cursor-pointer ${
                  city === ''
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-[#F2E7D3] text-[#6B5E54] border-[#1E1815]'
                }`}
              >
                All
              </button>
              {CITY_OPTIONS.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setCity(c)}
                  className={`rounded-full px-2.5 py-1 text-[11px] font-medium shrink-0 border cursor-pointer ${
                    city === c
                      ? 'bg-[#D9381E] text-white border-[#D9381E]'
                      : 'bg-[#F2E7D3] text-[#6B5E54] border-[#1E1815]'
                  }`}
                >
                  {c}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-3 space-y-2">
            {loading && (
              <div className="flex items-center justify-center py-10 text-[#6B5E54]">
                <Loader2 className="h-5 w-5 animate-spin" />
              </div>
            )}
            {error && (
              <div className="rounded-xl bg-rose-50 border border-rose-200 px-3 py-2 text-xs text-rose-700">
                {error}
              </div>
            )}
            {!loading && !error && restaurants.length === 0 && (
              <div className="text-center py-10 text-xs text-[#6B5E54]">
                No restaurants matched your filter.
              </div>
            )}
            {!loading &&
              restaurants.map((r) => (
                <div
                  key={r.id}
                  onClick={() => openMenu(r)}
                  className="rounded-xl border border-[#1E1815] bg-[#F2E7D3] hover:bg-[#FFFBF7] hover:border-[#D9381E]/50 p-3 transition-all cursor-pointer"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-[#1E1815] truncate">{r.name}</div>
                      <div className="text-[11px] text-[#6B5E54] mt-0.5 flex items-center gap-1.5">
                        <span>{r.cuisine}</span>
                        <span>·</span>
                        <span className="inline-flex items-center gap-0.5">
                          <MapPin className="h-2.5 w-2.5" />
                          {r.city}
                        </span>
                      </div>
                    </div>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-bold shrink-0 ${
                        r.is_open
                          ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                          : 'bg-rose-50 text-rose-700 border border-rose-200'
                      }`}
                    >
                      {r.is_open ? 'Open' : 'Closed'}
                    </span>
                  </div>
                  <div className="mt-2 flex items-center justify-between text-[11px] text-[#6B5E54]">
                    <div className="flex items-center gap-2">
                      <span className="inline-flex items-center gap-1 font-semibold text-[#1E1815]">
                        <Star className="h-3 w-3 fill-amber-400 text-amber-400" />
                        {r.rating.toFixed(1)}
                      </span>
                      {r.eta_minutes != null && (
                        <span
                          className="inline-flex items-center gap-1 text-[10px] font-medium text-[#6B5E54]"
                          title="Estimated from fastest qualifying dish prep time"
                        >
                          <Clock className="h-2.5 w-2.5 text-[#D9381E]" />
                          from ~{Math.round(r.eta_minutes)}m
                        </span>
                      )}
                    </div>
                    <span className="font-mono text-[10px] text-[#6B5E54]">{r.id}</span>
                  </div>
                </div>
              ))}
          </div>
        </>
      ) : (
        <div className="flex-1 overflow-y-auto p-3 space-y-3">
          <div className="rounded-xl bg-[#F2E7D3] border border-[#1E1815] p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-[#6B5E54]">
                {selected.cuisine} · {selected.city} · {selected.id}
              </span>
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                  selected.is_open
                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                    : 'bg-rose-50 text-rose-700 border border-rose-200'
                }`}
              >
                {selected.is_open ? 'Open' : 'Closed'}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                onAskGenie(`Check ${selected.name} (${selected.id})`);
                onClose?.();
              }}
              className="w-full rounded-lg bg-[#FDF4E1] hover:bg-[#FFE6D1] border border-[#D9381E]/30 text-[#9A3412] text-[11px] font-semibold py-1.5 cursor-pointer"
            >
              Ask Genie about {selected.name}
            </button>
          </div>

          {toast && (
            <div
              className={`rounded-xl px-3 py-2 text-[11px] font-medium border ${
                toast.type === 'ok'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-rose-50 border-rose-200 text-rose-700'
              }`}
            >
              {toast.text}
            </div>
          )}

          {menuLoading ? (
            <div className="flex items-center justify-center py-8 text-[#6B5E54]">
              <Loader2 className="h-5 w-5 animate-spin" />
            </div>
          ) : (
            <ul className="space-y-2">
              {dishes.map((d) => (
                <li
                  key={d.id}
                  className="rounded-xl border border-[#1E1815] bg-[#FFFDF7] p-2.5 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`h-2.5 w-2.5 rounded-xs border shrink-0 ${
                          d.veg_type === 'veg'
                            ? 'border-emerald-600 bg-emerald-500'
                            : d.veg_type === 'egg'
                              ? 'border-amber-600 bg-amber-400'
                              : 'border-rose-600 bg-rose-500'
                        }`}
                        title={d.veg_type}
                      />
                      <span className="text-xs font-semibold text-[#1E1815] truncate">
                        {d.name}
                      </span>
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-[#6B5E54]">
                      <span className="font-bold text-[#1E1815]">{formatINR(d.price)}</span>
                      {d.jain_friendly && (
                        <span className="rounded bg-amber-50 text-amber-700 px-1 font-semibold">
                          Jain
                        </span>
                      )}
                      {d.spice_level > 0 && (
                        <span className="inline-flex items-center text-orange-600">
                          <Flame className="h-2.5 w-2.5" />
                          {d.spice_level}
                        </span>
                      )}
                      <span className="font-mono text-[#6B5E54]">{d.id}</span>
                    </div>
                    {d.allergens.length > 0 && (
                      <div className="mt-0.5 text-[10px] text-rose-500">
                        Allergens: {d.allergens.join(', ')}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={addingDish === d.id}
                    onClick={() => handleAdd(d)}
                    className="shrink-0 rounded-lg border border-[#D9381E]/40 bg-[#FDF4E1] hover:bg-[#D9381E] hover:text-white text-[#9A3412] p-1.5 transition-colors cursor-pointer disabled:opacity-50"
                    title="Add to cart"
                  >
                    {addingDish === d.id ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Plus className="h-3.5 w-3.5" />
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
};
