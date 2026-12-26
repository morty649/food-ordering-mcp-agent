import React, { useEffect, useState } from 'react';
import { Loader2, ShieldAlert, X } from 'lucide-react';
import { api } from '../api';
import { ALLERGEN_OPTIONS, CITY_OPTIONS, DIET_OPTIONS } from '../constants';
import type { Diet, UserProfile } from '../types';

interface Props {
  open: boolean;
  profile: UserProfile;
  onClose: () => void;
  onUpdated: (profile: UserProfile) => void;
}

export const ProfileModal: React.FC<Props> = ({ open, profile, onClose, onUpdated }) => {
  const [diet, setDiet] = useState<Diet>(profile.diet);
  const [allergens, setAllergens] = useState<string[]>(profile.allergens || []);
  const [city, setCity] = useState<string>(profile.city || 'Bengaluru');
  const [budget, setBudget] = useState<string>(profile.budget != null ? String(profile.budget) : '');
  const [address, setAddress] = useState<string>(profile.delivery_address || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setDiet(profile.diet);
      setAllergens(profile.allergens || []);
      setCity(profile.city || 'Bengaluru');
      setBudget(profile.budget != null ? String(profile.budget) : '');
      setAddress(profile.delivery_address || '');
      setError(null);
    }
  }, [open, profile]);

  if (!open) return null;

  const toggleAllergen = (a: string) => {
    setAllergens((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const parsedBudget = budget.trim() === '' ? null : Number(budget);
      const updated = await api.updateProfile({
        diet,
        allergens,
        city,
        budget: parsedBudget !== null && Number.isFinite(parsedBudget) ? parsedBudget : null,
        delivery_address: address.trim() || undefined,
      });
      onUpdated(updated);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update profile');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-[2px]">
      <div className="w-full max-w-md rounded-2xl bg-[#FFFDF7] border border-[#1E1815] shadow-xl overflow-hidden animate-fade-up">
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#1E1815]">
          <div>
            <h2 className="text-base font-bold text-[#1E1815]">Profile & Guardrails</h2>
            <p className="text-xs text-[#6B5E54] mt-0.5">
              {profile.email || 'Demo sandbox profile'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-[#6B5E54] hover:bg-slate-100 hover:text-[#1E1815] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSave} className="p-5 space-y-4">
          {error && (
            <div className="rounded-xl bg-rose-50 border border-rose-200 px-3 py-2 text-xs font-medium text-rose-700">
              {error}
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-[#1E1815] mb-1.5">
              Diet Preference
            </label>
            <div className="grid grid-cols-2 gap-2">
              {DIET_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setDiet(opt.value)}
                  className={`rounded-xl border px-3 py-2 text-left transition-all cursor-pointer ${
                    diet === opt.value
                      ? 'border-[#D9381E] bg-[#FDF4E1] text-[#1E1815]'
                      : 'border-[#1E1815] bg-[#F2E7D3] text-[#6B5E54] hover:border-slate-300'
                  }`}
                >
                  <div className="text-xs font-bold">{opt.label}</div>
                  <div className="text-[10px] text-[#6B5E54]">{opt.desc}</div>
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="flex items-center gap-1.5 text-xs font-semibold text-[#1E1815] mb-1.5">
              <ShieldAlert className="h-3.5 w-3.5 text-rose-500" />
              Hard-Blocked Allergens
            </label>
            <div className="flex flex-wrap gap-1.5">
              {ALLERGEN_OPTIONS.map((a) => {
                const active = allergens.includes(a.value);
                return (
                  <button
                    key={a.value}
                    type="button"
                    onClick={() => toggleAllergen(a.value)}
                    className={`rounded-full px-3 py-1 text-xs font-medium border transition-colors cursor-pointer ${
                      active
                        ? 'bg-rose-50 text-rose-700 border-rose-300'
                        : 'bg-[#F2E7D3] text-[#6B5E54] border-[#1E1815] hover:border-slate-300'
                    }`}
                  >
                    {a.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[#1E1815] mb-1">City</label>
              <select
                value={city}
                onChange={(e) => setCity(e.target.value)}
                className="w-full rounded-xl border border-[#1E1815] bg-[#F2E7D3] px-3 py-2 text-sm text-[#1E1815] focus:border-[#D9381E] focus:bg-[#FFFDF7] focus:outline-none"
              >
                {CITY_OPTIONS.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#1E1815] mb-1">
                Default Budget (₹)
              </label>
              <input
                type="number"
                min={0}
                value={budget}
                onChange={(e) => setBudget(e.target.value)}
                placeholder="No limit"
                className="w-full rounded-xl border border-[#1E1815] bg-[#F2E7D3] px-3 py-2 text-sm text-[#1E1815] placeholder:text-[#6B5E54] focus:border-[#D9381E] focus:bg-[#FFFDF7] focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#1E1815] mb-1">
              Delivery Address
            </label>
            <input
              type="text"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder={`City Center, ${city}`}
              className="w-full rounded-xl border border-[#1E1815] bg-[#F2E7D3] px-3 py-2 text-sm text-[#1E1815] placeholder:text-[#6B5E54] focus:border-[#D9381E] focus:bg-[#FFFDF7] focus:outline-none"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#1E1815]">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl px-4 py-2 text-xs font-semibold text-[#6B5E54] hover:bg-slate-100 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-xl bg-[#D9381E] hover:bg-[#B92D17] text-white px-4 py-2 text-xs font-semibold flex items-center gap-1.5 shadow-sm shadow-[#D9381E]/25 cursor-pointer disabled:opacity-60"
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Save Changes
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
