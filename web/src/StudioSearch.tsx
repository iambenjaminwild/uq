/** Pill-style search field shared by UQ Studio surfaces — icon, focus ring,
 *  and a clear button. Uses app CSS vars so it follows the Studio theme. */
export function StudioSearch({ value, onChange, placeholder, autoFocus }: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  autoFocus?: boolean;
}) {
  return (
    <span className="studio-search">
      <i className="bi bi-search" />
      <input
        value={value}
        onChange={e => onChange(e.target.value)}
        placeholder={placeholder ?? 'Search…'}
        autoFocus={autoFocus}
      />
      {value && (
        <button type="button" className="studio-search-clear" aria-label="Clear search" onClick={() => onChange('')}>
          <i className="bi bi-x" />
        </button>
      )}
    </span>
  );
}
