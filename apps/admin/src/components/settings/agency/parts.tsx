import { useEffect, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronUp, Plus, Trash2, X } from '../../icons';
import { Card } from '../../ui/Card';
import { Button } from '../../ui/Button';
import { Input } from '../../ui/Input';
import { Select } from '../../ui/Select';
import { cn } from '../../../lib/cn';
import { useT } from '../../../i18n';
import { CURRENCIES, LEN, emptyPrice, fieldId, priceText, type AgencyDraft, type PriceDraft } from './draft';

/** What every agency card gets from the group: the shared draft, its updater and the errors by path. */
export interface CardProps {
  draft: AgencyDraft;
  /** Change the draft: `fn` edits a copy. */
  update: (fn: (d: AgencyDraft) => void) => void;
  /** The error at exactly this path. */
  err: (path: string) => string | undefined;
  /** The first error at this path or under it: a list's own error or one of its items'. */
  errUnder: (path: string) => string | undefined;
  /** Superadmins see the generated keys. */
  superadmin: boolean;
}

/**
 * A card of the agency settings, in the other settings cards' look. `aside` sits right of the title (a small control
 * the card's hint refers to); a card that is one list takes its `path`: the scroll target and the list's own error.
 */
export function AgencyCard({
  title,
  description,
  aside,
  path,
  error,
  children,
}: {
  title: string;
  description?: string;
  aside?: ReactNode;
  path?: string;
  error?: string;
  children: ReactNode;
}) {
  return (
    <section id={path ? fieldId(path) : undefined}>
      <Card>
        <div className="mb-4 flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <div className="min-w-0 flex-1">
            <h2 className="text-sm font-semibold text-gray-900">{title}</h2>
            {description && <p className="mt-1 text-xs text-gray-500">{description}</p>}
          </div>
          {aside}
        </div>
        <div className="space-y-6">{children}</div>
        {error && <ErrorText>{error}</ErrorText>}
      </Card>
    </section>
  );
}

/**
 * Which items of a list are open. `initial` (new and blank items) start open; an item in `broken` (an error under it)
 * is open, and stays open once its error is fixed, so the row doesn't fold under the cursor mid-typing.
 */
export function useOpenItems(initial: () => string[], broken: string[]) {
  const [open, setOpen] = useState<Set<string>>(() => new Set(initial()));
  const brokenKey = broken.join(' ');
  useEffect(() => {
    if (broken.length === 0) return;
    setOpen((current) => (broken.every((id) => current.has(id)) ? current : new Set([...current, ...broken])));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [brokenKey]);
  return {
    isOpen: (id: string) => open.has(id) || broken.includes(id),
    toggle: (id: string) =>
      setOpen((current) => {
        const next = new Set(current);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      }),
    add: (id: string) => setOpen((current) => (current.has(id) ? current : new Set(current).add(id))),
  };
}

/**
 * A list item as one line that opens to its fields: the chevron, an optional number, the title, a grey `meta` (a
 * price, «обов’язкове · для всіх послуг»), then the item's controls. A broken item has a red border.
 */
export function CollapsibleItem({
  expanded,
  onToggle,
  broken,
  index,
  title,
  meta,
  badge,
  controls,
  error,
  children,
}: {
  expanded: boolean;
  onToggle: () => void;
  broken?: boolean;
  /** Shown as «1.» before the title, for lists whose order matters. */
  index?: number;
  title: string;
  meta?: string;
  /** After the meta, inside the toggle (a superadmin's key). */
  badge?: ReactNode;
  controls: ReactNode;
  /** The item's own error, shown folded too. */
  error?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn('rounded-lg border', broken ? 'border-red-200' : 'border-gray-200')}>
      <div className="flex items-center gap-2 py-1.5 pl-3 pr-1.5">
        <button type="button" aria-expanded={expanded} onClick={onToggle} className="flex min-w-0 flex-1 items-center gap-2 py-1 text-left">
          {expanded ? <ChevronUp className="h-4 w-4 flex-none text-gray-400" /> : <ChevronDown className="h-4 w-4 flex-none text-gray-400" />}
          {index !== undefined && <span className="flex-none text-sm text-gray-400">{index + 1}.</span>}
          <span className="max-w-[70%] flex-none truncate text-sm font-medium text-gray-900">{title}</span>
          {meta && <span className="min-w-0 truncate text-xs text-gray-500">{meta}</span>}
          {badge}
        </button>
        {controls}
      </div>
      {error && (
        <div className="px-3 pb-2">
          <ErrorText>{error}</ErrorText>
        </div>
      )}
      {expanded && <div className="space-y-4 border-t border-gray-100 px-3 pb-4 pt-3">{children}</div>}
    </div>
  );
}

/** A part of a card: a label, a hint, its items, the list's own error and its add button. */
export function Block({
  title,
  hint,
  path,
  error,
  children,
}: {
  title: string;
  hint?: string;
  /** The list's path: its error and the scroll target. */
  path?: string;
  error?: string;
  children: ReactNode;
}) {
  return (
    <section id={path ? fieldId(path) : undefined} className="space-y-2">
      <div>
        <h3 className="text-sm font-medium text-gray-700">{title}</h3>
        {hint && <p className="text-xs text-gray-400 mt-0.5">{hint}</p>}
      </div>
      {children}
      {error && <ErrorText>{error}</ErrorText>}
    </section>
  );
}

export function Hint({ children }: { children: ReactNode }) {
  return <p className="text-xs text-gray-400 mt-1">{children}</p>;
}

/** An error not shown by an input itself; `data-agency-error` lets «Показати» find it. */
export function ErrorText({ children }: { children: ReactNode }) {
  return (
    <p data-agency-error="true" className="text-xs text-red-500 mt-1">
      {children}
    </p>
  );
}

/** A labelled checkbox in the settings sections' style. */
export function Check({ checked, onChange, label, title }: { checked: boolean; onChange: (checked: boolean) => void; label: ReactNode; title?: string }) {
  return (
    <label className="flex items-center gap-2 text-sm text-gray-700 cursor-pointer" title={title}>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="h-4 w-4 rounded border-gray-300 text-gray-900 focus:ring-gray-900"
      />
      {label}
    </label>
  );
}

function IconBtn({
  label,
  onClick,
  disabled,
  danger,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'grid h-8 w-8 flex-none place-items-center rounded-md text-gray-400 transition-colors hover:bg-gray-100 disabled:opacity-30 disabled:hover:bg-transparent',
        danger ? 'hover:text-red-500' : 'hover:text-gray-700',
      )}
    >
      {children}
    </button>
  );
}

/** Move up, move down, remove: the controls of a list item. */
export function ItemControls({ index, count, onMove, onRemove }: { index: number; count: number; onMove: (to: number) => void; onRemove: () => void }) {
  const { t } = useT();
  return (
    <div className="flex flex-none items-center">
      {count > 1 && (
        <>
          <IconBtn label={t('agency.move_up')} disabled={index === 0} onClick={() => onMove(index - 1)}>
            <ChevronUp className="h-4 w-4" />
          </IconBtn>
          <IconBtn label={t('agency.move_down')} disabled={index === count - 1} onClick={() => onMove(index + 1)}>
            <ChevronDown className="h-4 w-4" />
          </IconBtn>
        </>
      )}
      <IconBtn label={t('agency.remove')} onClick={onRemove} danger>
        <Trash2 className="h-4 w-4" />
      </IconBtn>
    </div>
  );
}

/** «Додати …» under a list; gone once the list is full. */
export function AddButton({ label, onClick, hidden }: { label: string; onClick: () => void; hidden?: boolean }) {
  if (hidden) return null;
  return (
    <Button variant="secondary" size="sm" onClick={onClick}>
      <Plus className="h-3.5 w-3.5" />
      {label}
    </Button>
  );
}

/** Words as chips: Enter or a comma adds one, Backspace in the empty box removes the last, × removes any. */
export function TagInput({
  id,
  label,
  hint,
  values,
  onChange,
  max,
  maxLength,
  placeholder,
  error,
  hideLabel,
}: {
  id: string;
  label: string;
  /** The card's title already says it: the label is for screen readers only. */
  hideLabel?: boolean;
  hint?: string;
  values: string[];
  onChange: (values: string[]) => void;
  max: number;
  maxLength: number;
  placeholder?: string;
  error?: string;
}) {
  const { t } = useT();
  const [text, setText] = useState('');
  const add = (parts: string[]) => {
    const next = [...values];
    for (const part of parts) {
      const value = part.trim();
      if (value && next.length < max && !next.some((v) => v.toLowerCase() === value.toLowerCase())) next.push(value);
    }
    if (next.length !== values.length) onChange(next);
  };
  return (
    <div>
      <label htmlFor={id} className={hideLabel ? 'sr-only' : 'text-sm font-medium text-gray-700'}>
        {label}
      </label>
      <div
        className={cn(
          !hideLabel && 'mt-1',
          'flex flex-wrap items-center gap-1.5 rounded-lg border bg-white px-2 py-1.5 focus-within:ring-2 focus-within:ring-gray-900',
          error ? 'border-red-500' : 'border-gray-300',
        )}
      >
        {values.map((value, i) => (
          <span key={`${value}-${i}`} className="inline-flex items-center gap-1 rounded-full bg-gray-100 py-0.5 pl-2.5 pr-1 text-sm text-gray-700">
            {value}
            <button
              type="button"
              aria-label={`${t('agency.remove')}: ${value}`}
              onClick={() => onChange(values.filter((_, j) => j !== i))}
              className="grid h-5 w-5 place-items-center rounded-full text-gray-400 hover:bg-gray-200 hover:text-gray-700"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </span>
        ))}
        {values.length < max && (
          <input
            id={id}
            value={text}
            maxLength={maxLength}
            placeholder={values.length === 0 ? placeholder : undefined}
            aria-invalid={!!error}
            onChange={(e) => {
              const parts = e.target.value.split(',');
              if (parts.length > 1) add(parts.slice(0, -1));
              setText(parts[parts.length - 1]);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                add([text]);
                setText('');
              } else if (e.key === 'Backspace' && !text && values.length > 0) {
                onChange(values.slice(0, -1));
              }
            }}
            onBlur={() => {
              add([text]);
              setText('');
            }}
            className="min-w-[8rem] flex-1 border-0 bg-transparent px-1 py-0.5 text-base outline-none focus:ring-0 sm:text-sm"
          />
        )}
      </div>
      {hint && <Hint>{hint}</Hint>}
      {error && <ErrorText>{error}</ErrorText>}
    </div>
  );
}

/** Price anchors: amount, currency, what it's per, «від», and how the agent will say it. */
export function PriceRows({
  path,
  prices,
  max,
  onChange,
  err,
}: {
  path: string;
  prices: PriceDraft[];
  max: number;
  onChange: (prices: PriceDraft[]) => void;
  err: (path: string) => string | undefined;
}) {
  const { t } = useT();
  const set = (i: number, patch: Partial<PriceDraft>) => onChange(prices.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  return (
    <div className="space-y-2">
      {prices.map((price, i) => {
        const at = `${path}.${i}`;
        const preview = priceText(price);
        const known = (CURRENCIES as readonly string[]).includes(price.currency);
        return (
          <div key={price._cid}>
            <div className="flex flex-wrap items-start gap-2">
              <div className="w-32">
                <Input
                  id={fieldId(`${at}.amount`)}
                  aria-label={t('agency.price_amount')}
                  placeholder={t('agency.price_amount')}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  step={1}
                  value={price.amount}
                  aria-invalid={!!err(`${at}.amount`)}
                  error={err(`${at}.amount`)}
                  onChange={(e) => set(i, { amount: e.target.value === '' ? '' : Number(e.target.value) })}
                />
              </div>
              <div className="w-24">
                <Select
                  id={fieldId(`${at}.currency`)}
                  aria-label={t('agency.price_currency')}
                  value={price.currency}
                  aria-invalid={!!err(`${at}.currency`)}
                  error={err(`${at}.currency`)}
                  onChange={(e) => set(i, { currency: e.target.value })}
                >
                  <option value="UAH">грн</option>
                  <option value="USD">$</option>
                  {!known && <option value={price.currency}>{price.currency}</option>}
                </Select>
              </div>
              <div className="min-w-[8rem] flex-1">
                <Input
                  id={fieldId(`${at}.unit`)}
                  aria-label={t('agency.price_unit')}
                  placeholder={t('agency.price_unit_ph')}
                  maxLength={LEN.unit}
                  value={price.unit ?? ''}
                  error={err(`${at}.unit`)}
                  onChange={(e) => set(i, { unit: e.target.value })}
                />
              </div>
              <div className="flex h-[38px] items-center gap-1">
                <Check checked={!!price.from} onChange={(from) => set(i, { from })} label={t('agency.price_from')} title={t('agency.price_from_hint')} />
                <IconBtn label={t('agency.remove')} onClick={() => onChange(prices.filter((_, j) => j !== i))} danger>
                  <Trash2 className="h-4 w-4" />
                </IconBtn>
              </div>
            </div>
            {preview && <p className="mt-1 text-xs text-gray-500">{t('agency.price_preview', { price: preview })}</p>}
          </div>
        );
      })}
      {err(path) && <ErrorText>{err(path)}</ErrorText>}
      <AddButton label={t('agency.price_add')} hidden={prices.length >= max} onClick={() => onChange([...prices, emptyPrice()])} />
    </div>
  );
}
