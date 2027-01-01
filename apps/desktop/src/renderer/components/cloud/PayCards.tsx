import { tx } from '../../texts.js';
import type { PaymentMethodSummary } from './billingApi.js';
import '../banner/banner.css';

const WALLET: Record<string, string> = { apple_pay: 'Apple Pay', google_pay: 'Google Pay' };
const two = (n: number) => String(n).padStart(2, '0');

/** Your card as a card. A new one is dealt over the old. */
export function PayCard({ method, dealt }: { method: PaymentMethodSummary; dealt: boolean }) {
  return (
    <div key={`${method.brand}${method.last4}`} className="pay-card" data-dealt={dealt || undefined} aria-hidden="true">
      <i /><b>•••• •••• •••• {method.last4}</b>
      <span><span>{method.wallet ? WALLET[method.wallet] : method.brand}</span><span>{two(method.expMonth)}/{two(method.expYear % 100)}</span></span>
    </div>
  );
}

/** The named test cards, while billing is simulated. */
const TEST: { id: string; brand: string; last4: string; declines?: boolean }[] = [
  { id: 'visa-success', brand: 'Visa', last4: '4242' }, { id: 'mastercard-success', brand: 'Mastercard', last4: '4444' },
  { id: 'amex-success', brand: 'Amex', last4: '8431' }, { id: 'visa-declines', brand: 'Visa', last4: '0002', declines: true },
];

/** Pick a test card by what it looks like. */
export function CardChoices({ value, onPick, declined, disabled = false }: { value: string | null; onPick: (id: string) => void; /** The card the bank just refused. */ declined?: string | null; disabled?: boolean }) {
  return (
    <div role="radiogroup" aria-label={tx('Test card')} className="pay-choices" data-testid="billing-test-cards">
      {TEST.map((c) => (
        <button key={c.id} type="button" role="radio" aria-checked={value === c.id} className="pay-card" disabled={disabled} data-card={c.id} data-declined={declined === c.id || undefined} onClick={() => onPick(c.id)}
          aria-label={c.declines ? tx('{brand} ending {last4}, is declined', { brand: c.brand, last4: c.last4 }) : tx('{brand} ending {last4}', { brand: c.brand, last4: c.last4 })}>
          <i /><b>•••• {c.last4}</b><span><span>{c.brand}</span><span>{c.declines ? tx('Declines') : tx('Works')}</span></span>
        </button>
      ))}
    </div>
  );
}
