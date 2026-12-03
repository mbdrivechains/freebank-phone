import type { Tx } from './api';
// sECX display and input, and grams for notes on a gram-notes chain (desktop v0.7.1 says the unit).

/** 12.5 -> "12.50", 0.00012 -> "0.00012", at most 8 decimals. */
export function fmtEcx(n: number): string {
  if (!Number.isFinite(n)) return '—';
  const neg = n < 0;
  let s = Math.abs(n).toFixed(8).replace(/0+$/, '');
  const [i, f = ''] = s.split('.');
  s = i.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + f.padEnd(2, '0');
  return (neg ? '-' : '') + s;
}

/** Parse what the user typed. Accepts "0.05", ".05", "0,05" (comma keypads). null if invalid. */
export function parseAmount(input: string): number | null {
  const s = input.trim().replace(',', '.');
  if (!/^(\d+(\.\d{0,8})?|\.\d{1,8})$/.test(s)) return null;
  const n = Number(s);
  return n > 0 && Number.isFinite(n) ? Math.round(n * 1e8) / 1e8 : null;
}

/** Milligrams as grams, grouped, without trailing zeros: 300000 -> "300", 1234567 -> "1,234.567", 500 -> "0.5". */
export function fmtGrams(mg: number | null | undefined): string {
  if (typeof mg !== 'number' || !Number.isFinite(mg)) return '—';
  const s = Math.round(Math.abs(mg));
  const whole = Math.floor(s / 1000).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const frac = String(s % 1000).padStart(3, '0').replace(/0+$/, '');
  return (mg < 0 ? '-' : '') + whole + (frac ? '.' + frac : '');
}

/** Grams typed in ("1.5", "1,5") as whole mg; null unless a plain decimal above zero with at most 3 places. */
export function parseGrams(input: string): number | null {
  const s = input.trim().replace(',', '.');
  if (!/^(\d+(\.\d{0,3})?|\.\d{1,3})$/.test(s)) return null;
  const [w, f = ''] = s.split('.');
  const mg = Number(w || '0') * 1000 + Number(f.padEnd(3, '0'));
  return Number.isSafeInteger(mg) && mg > 0 ? mg : null;
}

export function fmtTime(unix: number): string {
  if (!unix) return '';
  const d = new Date(unix * 1000);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  return sameDay
    ? d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
}

/** A history line's name. `kind` (desktop v0.7.12) tells a coinbase line apart, as the desktop's History does: a deposit
 *  from eCash, a cancelled withdrawal's refund, or a block this wallet won (ux's FRICTION 57: a deposit said "Mined"). */
export function categoryLabel(c: string, amount: number, kind?: string | null): string {
  const later = c === 'immature' ? ' (spendable after the next block)' : '';
  if (kind === 'deposit') return `Deposit from eCash${later}`;
  if (kind === 'refund') return `Withdrawal cancelled: refund${later}`;
  // Desktop v0.7.13: a hosted wallet's float from its house, for its payments' fees (ux, 12-02).
  if (kind === 'float') return "From the house, for your payments' fees";
  switch (c) {
    case 'receive': return 'Received';
    case 'send': return 'Sent';
    case 'generate': return 'Won a FreeBank block';
    case 'immature': return 'Won a FreeBank block (spendable after the next block)';
    case 'orphan': return 'Won block, not kept';
    default: return amount < 0 ? 'Sent' : 'Received';
  }
}

/** A history line's name: a note payment the desktop can tell (v0.7.13) names its house, "Received uxtest's notes",
 *  since its sECX amount is only what the notes ride on (ux, 12-02: "+0.00001" for 10 g). */
export function txLabel(tx: Pick<Tx, 'category' | 'amount' | 'kind' | 'notes'>): string {
  if (tx.notes) return `${tx.category === 'send' ? 'Sent' : 'Received'} ${tx.notes.name ?? `house #${tx.notes.house}`}'s notes`;
  return categoryLabel(tx.category, tx.amount, tx.kind);
}

/** A history line's amount: "+10 g" of notes, or its sECX, "+0.5" / "-0.2". */
export function txAmount(tx: Pick<Tx, 'category' | 'amount' | 'notes'>): string {
  if (tx.notes) {
    const sign = tx.category === 'send' ? '-' : '+';
    return sign + (tx.notes.unit === 'mg' ? `${fmtGrams(tx.notes.units)} g` : fmtEcx(tx.notes.units / 1e8));
  }
  return (tx.amount > 0 ? '+' : '') + fmtEcx(tx.amount);
}

export function shortId(s: string, n = 8): string {
  return s.length > n * 2 + 1 ? s.slice(0, n) + '…' + s.slice(-n) : s;
}

export function defaultDeviceName(ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''): string {
  if (/Android/i.test(ua)) return 'Android phone';
  if (/iPad/i.test(ua)) return 'iPad';
  return 'iPhone';
}
