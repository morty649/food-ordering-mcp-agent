export interface DemoProfile {
  id: string;
  label: string;
  subtitle: string;
  diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
  allergens: string[];
  city: string;
  budget: number;
  accent: string;
}

export const DEMO_PROFILES: DemoProfile[] = [
  {
    id: 'veg-blr',
    label: 'Veg · No Peanut',
    subtitle: 'Bengaluru · ₹500',
    diet: 'veg',
    allergens: ['peanut'],
    city: 'Bengaluru',
    budget: 500,
    accent: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  },
  {
    id: 'jain-del',
    label: 'Jain · Gluten-Free',
    subtitle: 'Delhi · ₹600',
    diet: 'jain',
    allergens: ['gluten'],
    city: 'Delhi',
    budget: 600,
    accent: 'bg-amber-50 text-amber-700 border-amber-200',
  },
  {
    id: 'nonveg-chn',
    label: 'Non-Veg · Egg Allergy',
    subtitle: 'Chennai · ₹700',
    diet: 'nonveg',
    allergens: ['egg'],
    city: 'Chennai',
    budget: 700,
    accent: 'bg-rose-50 text-rose-700 border-rose-200',
  },
  {
    id: 'budget-pun',
    label: 'Veg · Budget ₹400',
    subtitle: 'Pune · ₹400',
    diet: 'veg',
    allergens: [],
    city: 'Pune',
    budget: 400,
    accent: 'bg-sky-50 text-sky-700 border-sky-200',
  },
];

export const STARTER_PROMPTS = [
  'Spicy veg under ₹300 in 30m, no peanuts',
  'Order 10 paneer biryanis',
  'Check Dosa Junction 7',
  'Something nice',
];

export const DIET_OPTIONS: { value: 'veg' | 'jain' | 'eggetarian' | 'nonveg'; label: string; desc: string }[] = [
  { value: 'veg', label: 'Veg', desc: 'Vegetarian dishes only' },
  { value: 'jain', label: 'Jain', desc: 'Strict Jain-friendly only' },
  { value: 'eggetarian', label: 'Eggetarian', desc: 'Veg + egg dishes' },
  { value: 'nonveg', label: 'Non-Veg', desc: 'All dietary categories' },
];

export const ALLERGEN_OPTIONS: { value: string; label: string }[] = [
  { value: 'dairy', label: 'Dairy' },
  { value: 'gluten', label: 'Gluten' },
  { value: 'soy', label: 'Soy' },
  { value: 'peanut', label: 'Peanut' },
  { value: 'tree_nut', label: 'Tree Nut' },
  { value: 'egg', label: 'Egg' },
  { value: 'shellfish', label: 'Shellfish' },
];

export const CITY_OPTIONS = [
  'Bengaluru',
  'Mumbai',
  'Delhi',
  'Hyderabad',
  'Pune',
  'Chennai',
];

export const ORDER_STEPS = [
  { key: 'PLACED', label: 'Placed', window: '0–15s' },
  { key: 'ACCEPTED', label: 'Accepted', window: '15–45s' },
  { key: 'PREPARING', label: 'Preparing', window: '45–90s' },
  { key: 'OUT_FOR_DELIVERY', label: 'On the way', window: '90–150s' },
  { key: 'DELIVERED', label: 'Delivered', window: '150s+' },
] as const;

export function formatINR(amount: number | null | undefined): string {
  if (amount == null || Number.isNaN(amount)) return '₹0';
  return `₹${Math.round(amount).toLocaleString('en-IN')}`;
}

export function formatDietBadge(diet: string): string {
  switch (diet.toLowerCase()) {
    case 'jain':
      return 'Jain';
    case 'veg':
      return 'Veg';
    case 'eggetarian':
    case 'egg':
      return 'Eggetarian';
    case 'nonveg':
    case 'non-veg':
      return 'Non-Veg';
    default:
      return diet;
  }
}

export function formatAllergen(a: string): string {
  return a
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function isOrderTerminal(status: string | undefined): boolean {
  return status === 'DELIVERED' || status === 'CANCELLED';
}

export function isOrderCancellable(status: string | undefined): boolean {
  return status === 'PLACED' || status === 'ACCEPTED' || status === 'PREPARING';
}
