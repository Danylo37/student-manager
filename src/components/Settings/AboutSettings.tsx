import { useEffect, useState } from 'react';
import { formatDate } from '@/utils/dateHelpers';
import type { ReleaseList } from '@/types';

/** The notes are written as a markdown list; any other line stays a paragraph. */
function Notes({ text }: { text: string }) {
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== '');
  return (
    <div className="space-y-1.5 text-sm text-gray-700 leading-relaxed">
      {lines.map((line, i) => {
        const item = /^\s*[-*]\s+(.*)$/.exec(line);
        return item ? (
          <div key={i} className="flex gap-2">
            <span className="text-gray-400">•</span>
            <span>{item[1]}</span>
          </div>
        ) : (
          <p key={i}>{line.replace(/^#+\s*/, '')}</p>
        );
      })}
    </div>
  );
}

function AboutSettings() {
  const [list, setList] = useState<ReleaseList | null>(null);

  useEffect(() => {
    void window.electron.getReleases().then(setList);
  }, []);

  if (!list) return <p className="text-sm text-gray-400">Завантаження...</p>;

  const { current, releases, isFresh } = list;
  const opened = releases.some((r) => r.version === current) ? current : releases[0]?.version;

  return (
    <div className="space-y-4">
      <p className="text-sm text-gray-600">
        Встановлена версія: <strong className="text-gray-800">{current}</strong>
      </p>
      {!isFresh && (
        <p className="text-sm text-amber-700">
          {releases.length > 0
            ? 'Не вдалося оновити список, показано збережений раніше.'
            : 'Не вдалося завантажити список оновлень. Перевірте інтернет і відкрийте вкладку ще раз.'}
        </p>
      )}
      {releases.map(({ version, publishedAt, notes }) => (
        <details
          key={version}
          open={version === opened}
          className="border border-gray-200 rounded-lg px-4 py-3"
        >
          <summary className="cursor-pointer text-sm">
            <span className="font-semibold text-gray-800">{version}</span>
            <span className="ml-2 text-gray-500">
              {formatDate(new Date(publishedAt), 'd MMMM yyyy')}
            </span>
            {version === current && <span className="ml-2 text-blue-600">встановлена</span>}
          </summary>
          <div className="mt-3">
            <Notes text={notes} />
          </div>
        </details>
      ))}
    </div>
  );
}

export default AboutSettings;
