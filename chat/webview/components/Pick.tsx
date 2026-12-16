// A pill showing the chosen option and a chevron, with the native select invisible on top.
export function Pick({ label, value, options, onChange }: { label: string; value: string; options: { value: string; label: string }[]; onChange: (value: string, select: HTMLSelectElement) => void }) {
  return (
    <label class="det-pick">
      <span class="det-pick-text">{options.find((option) => option.value === value)?.label ?? value}</span>
      <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" aria-hidden="true">
        <path d="M6 9l6 6 6-6" />
      </svg>
      <select aria-label={label} value={value} onChange={(event) => onChange(event.currentTarget.value, event.currentTarget)}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}
