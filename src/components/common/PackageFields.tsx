import type { PackageDraft } from '@/utils/discounts';

const fieldClass =
  'px-3 py-2 bg-white border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 focus:border-transparent';

interface PackageFieldsProps {
  value: PackageDraft;
  onChange: (value: PackageDraft) => void;
  onRemove?: () => void;
  /** A discount for different prices makes sense in percent only. */
  percentOnly?: boolean;
}

/** One package in a row: how many lessons, and a percent off or a total. */
function PackageFields({ value, onChange, onRemove, percentOnly = false }: PackageFieldsProps) {
  const isPercent = value.unit === 'percent';
  return (
    <div className="flex items-center gap-2 text-sm text-gray-600 whitespace-nowrap">
      <input
        type="text"
        inputMode="numeric"
        value={value.count}
        onChange={(e) => onChange({ ...value, count: e.target.value })}
        onFocus={(e) => e.target.select()}
        className={`w-16 ${fieldClass}`}
        placeholder="10"
        aria-label="Кількість уроків"
      />
      {isPercent ? 'уроків, знижка' : 'уроків за'}
      <input
        type="text"
        inputMode="decimal"
        value={value.value}
        onChange={(e) => onChange({ ...value, value: e.target.value })}
        onFocus={(e) => e.target.select()}
        className={`w-24 ${fieldClass}`}
        placeholder={isPercent ? '10' : '3000.00'}
        aria-label={isPercent ? 'Знижка, %' : 'Сума пакета, ₴'}
      />
      {percentOnly ? (
        '%'
      ) : (
        <select
          value={value.unit}
          onChange={(e) =>
            onChange({ ...value, value: '', unit: e.target.value as PackageDraft['unit'] })
          }
          className={fieldClass}
          aria-label="Відсоток чи сума"
        >
          <option value="percent">%</option>
          <option value="uah">₴</option>
        </select>
      )}
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          title="Прибрати пакет"
          className="ml-auto px-1 text-lg text-gray-400 hover:text-red-500"
        >
          ×
        </button>
      )}
    </div>
  );
}

export default PackageFields;
