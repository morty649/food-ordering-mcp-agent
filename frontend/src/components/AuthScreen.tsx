import React, { useState } from 'react';
import { ArrowRight, Flame, Loader2, Mic, ShieldCheck, Zap } from 'lucide-react';
import { api } from '../api';
import {
  ALLERGEN_OPTIONS,
  CITY_OPTIONS,
  DEMO_PROFILES,
  DIET_OPTIONS,
  type DemoProfile,
} from '../constants';
import type { Diet, UserProfile } from '../types';

interface Props {
  onAuthenticated: (token: string, profile: UserProfile) => void;
}

const TICKER_ITEMS = [
  '120 KITCHENS',
  '3,000 DISHES',
  'BENGALURU',
  'MUMBAI',
  'DELHI',
  'HYDERABAD',
  'PUNE',
  'CHENNAI',
  'ZERO DELIVERY FEE',
  '₹2,000 SAFETY GATE',
  'NO SHADY PROMPT INJECTIONS',
];

const dietMarkClass = (diet: Diet) =>
  diet === 'nonveg' ? 'fssai-nonveg' : diet === 'eggetarian' ? 'fssai-egg' : 'fssai-veg';

export const AuthScreen: React.FC<Props> = ({ onAuthenticated }) => {
  const [tab, setTab] = useState<'login' | 'signup'>('login');
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [diet, setDiet] = useState<Diet>('veg');
  const [allergens, setAllergens] = useState<string[]>([]);
  const [city, setCity] = useState('Bengaluru');
  const [budget, setBudget] = useState('500');
  const [address, setAddress] = useState('');

  const toggleAllergen = (a: string) =>
    setAllergens((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading('form');
    try {
      if (tab === 'login') {
        const res = await api.login({ email: email.trim(), password });
        onAuthenticated(res.token, res.user);
      } else {
        const parsedBudget = budget.trim() ? Number(budget) : null;
        const res = await api.signup({
          email: email.trim(),
          password,
          name: name.trim() || undefined,
          diet,
          allergens,
          city,
          budget: parsedBudget && Number.isFinite(parsedBudget) ? parsedBudget : null,
          delivery_address: address.trim() || undefined,
        });
        onAuthenticated(res.token, res.user);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setLoading(null);
    }
  };

  const handleDemoProfile = async (demo: DemoProfile) => {
    setError(null);
    setLoading(demo.id);
    try {
      const res = await api.evalToken({
        diet: demo.diet,
        allergens: demo.allergens,
        city: demo.city,
        budget: demo.budget,
      });
      onAuthenticated(res.token, res.profile);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create demo session');
    } finally {
      setLoading(null);
    }
  };

  const tickerText = TICKER_ITEMS.join('  •  ') + '  •  ';

  return (
    <div className="min-h-screen zine-grain flex flex-col overflow-x-hidden">
      {/* Top editorial marquee ticker */}
      <div className="bg-[#1E1815] text-[#F2B705] border-b-2 border-[#1E1815] py-1.5 overflow-hidden select-none">
        <div className="animate-marquee font-mono text-[11px] font-semibold tracking-wider uppercase whitespace-nowrap">
          <span>{tickerText}</span>
          <span>{tickerText}</span>
        </div>
      </div>

      {/* Main broadsheet split */}
      <main className="flex-1 flex items-center justify-center px-5 py-8 sm:py-12">
        <div className="w-full max-w-6xl grid lg:grid-cols-12 gap-10 lg:gap-12 items-center">
          {/* Left Hero Poster */}
          <div className="lg:col-span-7 space-y-6">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="inline-block -rotate-2 bg-[#F2B705] text-[#1E1815] border-2 border-[#1E1815] shadow-[2px_2px_0_#1E1815] px-3 py-1 font-mono text-[11px] font-bold uppercase tracking-wider">
                Issue 01 — AI-Native Tiffin
              </span>
              <span className="inline-flex items-center gap-1.5 bg-[#6B2D5C] text-[#FFFDF7] border-2 border-[#1E1815] shadow-[2px_2px_0_#1E1815] px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-wide">
                <Mic className="h-3 w-3" />
                Hinglish Voice · Live
              </span>
            </div>

            <div className="space-y-3">
              <div className="flex items-center gap-3">
                <div className="h-12 w-12 rounded-xl bg-[#D9381E] text-[#FFFDF7] border-2 border-[#1E1815] shadow-[3px_3px_0_#1E1815] flex items-center justify-center shrink-0">
                  <Flame className="h-6 w-6" />
                </div>
                <span className="font-mono text-xs font-bold uppercase tracking-[0.2em] text-[#6B5E54]">
                  Est. 2026 · 6 Indian Cities
                </span>
              </div>

              <h1 className="font-display text-5xl sm:text-7xl font-black leading-[0.95] text-[#1E1815]">
                Twiggy{' '}
                <span className="italic text-[#D9381E] underline decoration-[#F2B705] decoration-[6px] underline-offset-4">
                  Genie
                </span>
              </h1>

              <p className="text-lg sm:text-xl font-medium text-[#1E1815]/90 max-w-xl leading-snug pt-2">
                Tell us your craving, your spice tolerance, and what&apos;s off-limits.
                We&apos;ll build the feast —{' '}
                <span className="font-display italic font-semibold">and guard your wallet.</span>
              </p>
            </div>

            {/* Rubber-stamped feature tags */}
            <div className="flex flex-wrap gap-2.5">
              {[
                { label: '8 Cuisines', bg: 'bg-[#FFFDF7]', dot: 'bg-[#D9381E]' },
                { label: 'Code-Enforced Allergens', bg: 'bg-[#EAF6EE]', dot: 'bg-[#1E7F5C]' },
                { label: '₹2K 2-Step Gate', bg: 'bg-[#FDF4E1]', dot: 'bg-[#F2B705]' },
                { label: 'Live Tiffin Rail', bg: 'bg-[#FFF1E6]', dot: 'bg-[#C85A17]' },
              ].map((t) => (
                <span
                  key={t.label}
                  className={`inline-flex items-center gap-2 ${t.bg} border-[1.5px] border-[#1E1815] shadow-[2px_2px_0_#1E1815] px-3 py-1.5 text-xs font-bold text-[#1E1815]`}
                >
                  <span className={`h-2 w-2 rounded-full ${t.dot} border border-[#1E1815]`} />
                  {t.label}
                </span>
              ))}
            </div>

            {/* 1-Click Demo Table Stamps */}
            <div className="pt-2 space-y-3">
              <div className="flex items-center justify-between gap-2 max-w-xl">
                <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-bold uppercase tracking-wider text-[#1E1815]">
                  <Zap className="h-3.5 w-3.5 text-[#D9381E]" />
                  Try a 1-Click Demo Table
                </span>
                <span className="font-mono text-[10px] text-[#6B5E54]">
                  Instant isolated profile
                </span>
              </div>
              <div className="grid sm:grid-cols-2 gap-3 max-w-xl">
                {DEMO_PROFILES.map((demo) => {
                  const busy = loading === demo.id;
                  return (
                    <button
                      key={demo.id}
                      type="button"
                      disabled={loading !== null}
                      onClick={() => handleDemoProfile(demo)}
                      className="zine-btn text-left bg-[#FFFDF7] rounded-xl px-3.5 py-3 flex items-center justify-between gap-3 cursor-pointer disabled:opacity-60"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2">
                          <span className={`fssai-mark ${dietMarkClass(demo.diet)}`} />
                          <span className="font-display text-sm font-bold text-[#1E1815] truncate">
                            {demo.label}
                          </span>
                        </div>
                        <div className="font-mono-num text-[11px] text-[#6B5E54]">
                          {demo.city} · ₹{demo.budget}
                          {demo.allergens.length > 0 ? ` · no ${demo.allergens.join(', ')}` : ''}
                        </div>
                      </div>
                      <span className="shrink-0 h-8 w-8 rounded-lg bg-[#F2B705] border-[1.5px] border-[#1E1815] flex items-center justify-center">
                        {busy ? (
                          <Loader2 className="h-4 w-4 animate-spin text-[#1E1815]" />
                        ) : (
                          <ArrowRight className="h-4 w-4 text-[#1E1815]" />
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Right Pinned "Walk-In Order Slip" Auth Card */}
          <div className="lg:col-span-5">
            <div className="zine-card-lg rounded-2xl overflow-hidden lg:-rotate-[0.6deg] hover:rotate-0 focus-within:rotate-0 transition-transform duration-200">
              {/* Slip Header */}
              <div className="bg-[#1E1815] text-[#FFFDF7] px-5 py-3 flex items-center justify-between">
                <span className="font-mono text-[11px] font-bold uppercase tracking-widest">
                  Walk-In Order Slip
                </span>
                <span className="font-mono text-[10px] text-[#F2B705] flex items-center gap-1">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Authenticated
                </span>
              </div>

              <div className="p-5 sm:p-6 space-y-4">
                {/* Tab switch */}
                <div className="grid grid-cols-2 p-1 rounded-xl bg-[#F2E7D3] border-[1.5px] border-[#1E1815]">
                  <button
                    type="button"
                    onClick={() => {
                      setTab('login');
                      setError(null);
                    }}
                    className={`rounded-lg py-2 text-xs font-extrabold uppercase tracking-wide transition-all cursor-pointer ${
                      tab === 'login'
                        ? 'bg-[#FFFDF7] text-[#1E1815] border-[1.5px] border-[#1E1815] shadow-[2px_2px_0_#1E1815]'
                        : 'text-[#6B5E54] hover:text-[#1E1815]'
                    }`}
                  >
                    Sign In
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTab('signup');
                      setError(null);
                    }}
                    className={`rounded-lg py-2 text-xs font-extrabold uppercase tracking-wide transition-all cursor-pointer ${
                      tab === 'signup'
                        ? 'bg-[#FFFDF7] text-[#1E1815] border-[1.5px] border-[#1E1815] shadow-[2px_2px_0_#1E1815]'
                        : 'text-[#6B5E54] hover:text-[#1E1815]'
                    }`}
                  >
                    Pull Up a Chair
                  </button>
                </div>

                <form onSubmit={handleSubmit} className="space-y-3.5">
                  {tab === 'signup' && (
                    <div>
                      <label className="block font-mono text-[10px] font-bold uppercase tracking-wider text-[#6B5E54] mb-1">
                        Name
                      </label>
                      <input
                        type="text"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="Aarav Mehta"
                        className="w-full rounded-lg border-[1.5px] border-[#1E1815] bg-[#FFFDF7] px-3 py-2 text-sm focus:outline-none focus:bg-[#FBF5E8]"
                      />
                    </div>
                  )}

                  <div>
                    <label className="block font-mono text-[10px] font-bold uppercase tracking-wider text-[#6B5E54] mb-1">
                      Email
                    </label>
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="you@example.com"
                      className="w-full rounded-lg border-[1.5px] border-[#1E1815] bg-[#FFFDF7] px-3 py-2 text-sm focus:outline-none focus:bg-[#FBF5E8]"
                    />
                  </div>

                  <div>
                    <label className="block font-mono text-[10px] font-bold uppercase tracking-wider text-[#6B5E54] mb-1">
                      Password
                    </label>
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Min 6 characters"
                      className="w-full rounded-lg border-[1.5px] border-[#1E1815] bg-[#FFFDF7] px-3 py-2 text-sm focus:outline-none focus:bg-[#FBF5E8]"
                    />
                  </div>

                  {tab === 'signup' && (
                    <>
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="block font-mono text-[10px] font-bold uppercase tracking-wider text-[#6B5E54] mb-1">
                            Diet
                          </label>
                          <select
                            value={diet}
                            onChange={(e) => setDiet(e.target.value as Diet)}
                            className="w-full rounded-lg border-[1.5px] border-[#1E1815] bg-[#FFFDF7] px-2.5 py-2 text-sm font-medium focus:outline-none"
                          >
                            {DIET_OPTIONS.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="block font-mono text-[10px] font-bold uppercase tracking-wider text-[#6B5E54] mb-1">
                            City
                          </label>
                          <select
                            value={city}
                            onChange={(e) => setCity(e.target.value)}
                            className="w-full rounded-lg border-[1.5px] border-[#1E1815] bg-[#FFFDF7] px-2.5 py-2 text-sm font-medium focus:outline-none"
                          >
                            {CITY_OPTIONS.map((c) => (
                              <option key={c} value={c}>
                                {c}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      <div className="grid grid-cols-3 gap-3">
                        <div>
                          <label className="block font-mono text-[10px] font-bold uppercase tracking-wider text-[#6B5E54] mb-1">
                            Budget (₹)
                          </label>
                          <input
                            type="number"
                            min={1}
                            value={budget}
                            onChange={(e) => setBudget(e.target.value)}
                            className="w-full rounded-lg border-[1.5px] border-[#1E1815] bg-[#FFFDF7] px-2.5 py-2 text-sm font-mono-num focus:outline-none"
                          />
                        </div>
                        <div className="col-span-2">
                          <label className="block font-mono text-[10px] font-bold uppercase tracking-wider text-[#6B5E54] mb-1">
                            Address
                          </label>
                          <input
                            type="text"
                            value={address}
                            onChange={(e) => setAddress(e.target.value)}
                            placeholder="Indiranagar 100ft Rd"
                            className="w-full rounded-lg border-[1.5px] border-[#1E1815] bg-[#FFFDF7] px-2.5 py-2 text-sm focus:outline-none"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block font-mono text-[10px] font-bold uppercase tracking-wider text-[#6B5E54] mb-1.5">
                          Block Allergens (Hard Server Gate)
                        </label>
                        <div className="flex flex-wrap gap-1.5">
                          {ALLERGEN_OPTIONS.map((opt) => {
                            const active = allergens.includes(opt.value);
                            return (
                              <button
                                key={opt.value}
                                type="button"
                                onClick={() => toggleAllergen(opt.value)}
                                className={`rounded-md border-[1.5px] border-[#1E1815] px-2.5 py-1 text-[11px] font-bold transition-colors cursor-pointer ${
                                  active
                                    ? 'bg-[#D9381E] text-[#FFFDF7] shadow-[1.5px_1.5px_0_#1E1815]'
                                    : 'bg-[#F2E7D3] text-[#1E1815] hover:bg-[#F2B705]/40'
                                }`}
                              >
                                {opt.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </>
                  )}

                  {error && (
                    <div className="rounded-lg bg-[#FFF1E6] border-[1.5px] border-[#C85A17] px-3 py-2 text-xs font-bold text-[#9A3412]">
                      {error}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={loading !== null}
                    className="zine-btn w-full rounded-xl bg-[#D9381E] hover:bg-[#B92D17] text-[#FFFDF7] font-extrabold text-sm py-3 flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                  >
                    {loading === 'form' && <Loader2 className="h-4 w-4 animate-spin" />}
                    {tab === 'login' ? 'Enter the Kitchen →' : 'Create Account & Start →'}
                  </button>
                </form>

                <p className="text-center font-mono text-[10px] text-[#6B5E54] pt-1 border-t border-dashed border-[#1E1815]/30">
                  Every cart &amp; order runs through authenticated MCP tools.
                </p>
              </div>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
};
