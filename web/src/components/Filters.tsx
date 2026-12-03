import { useId } from 'react';
import { CAMELOT_KEYS, getCompatibleCamelotKeys } from '@crate-stream/shared';
import { DEFAULT_FILTERS, type CrateFilters, type FormatFilter } from '../lib/filter';

interface Props {
  value: CrateFilters;
  onChange(next: CrateFilters): void;
  shown: number;
  total: number;
}

const FORMATS: { value: FormatFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'flac', label: 'FLAC' },
  { value: 'mp3', label: 'MP3' },
];

export function Filters({ value: f, onChange, shown, total }: Props) {
  const ids = { search: useId(), key: useId(), energy: useId() };
  const set = (patch: Partial<CrateFilters>) => onChange({ ...f, ...patch });
  const compat = f.camelotKey && f.harmonic ? getCompatibleCamelotKeys(f.camelotKey) : [];
  const dirty =
    f.search !== '' || f.camelotKey !== '' || f.harmonic || f.minEnergy !== DEFAULT_FILTERS.minEnergy || f.format !== 'all';

  return (
    <section className="filters" aria-label="Filters">
      <label htmlFor={ids.search} className="sr-only">
        Search title or artist
      </label>
      <input
        id={ids.search}
        className="search"
        type="search"
        inputMode="search"
        enterKeyHint="search"
        autoComplete="off"
        placeholder="Search title or artist"
        value={f.search}
        onChange={(e) => set({ search: e.target.value })}
      />

      <div className="filter-row">
        <div className="field">
          <label htmlFor={ids.key}>Key</label>
          <select id={ids.key} value={f.camelotKey} onChange={(e) => set({ camelotKey: e.target.value })}>
            <option value="">Any</option>
            {CAMELOT_KEYS.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
        </div>
        <button
          type="button"
          className="toggle"
          aria-pressed={f.harmonic}
          disabled={!f.camelotKey}
          onClick={() => set({ harmonic: !f.harmonic })}
        >
          Harmonic Match <span className="toggle-sub">±1 / rel</span>
        </button>
      </div>

      {compat.length > 0 && (
        <p className="compat" aria-label="Compatible keys">
          {compat.map((k, i) => (
            <span key={k} className={`badge key ${i === 0 ? 'key-exact' : 'key-compat'}`}>
              {k}
            </span>
          ))}
        </p>
      )}

      <div className="filter-row">
        <div className="field">
          <label htmlFor={ids.energy}>Min energy</label>
          <select id={ids.energy} value={f.minEnergy} onChange={(e) => set({ minEnergy: Number(e.target.value) })}>
            {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>
                {n === 1 ? 'Any (1+)' : `${n}+`}
              </option>
            ))}
          </select>
        </div>
        <div className="segmented" role="group" aria-label="Format">
          {FORMATS.map((o) => (
            <button key={o.value} type="button" aria-pressed={f.format === o.value} onClick={() => set({ format: o.value })}>
              {o.label}
            </button>
          ))}
        </div>
      </div>

      <div className="result-row">
        <span className="muted" aria-live="polite">
          {shown === total ? `${total} tracks` : `${shown} of ${total}`}
        </span>
        {dirty && (
          <button type="button" className="link-btn" onClick={() => onChange(DEFAULT_FILTERS)}>
            Reset
          </button>
        )}
      </div>
    </section>
  );
}
