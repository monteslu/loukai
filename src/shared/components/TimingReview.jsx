import { useMemo, useState } from 'react';
import { reviewTiming } from '../creator/reviewTiming.js';

export function TimingReview({ lines, profile, onPlay, onChange, saving }) {
  const [open, setOpen] = useState(false);
  const [undo, setUndo] = useState([]);
  const changes = useMemo(() => (open ? reviewTiming(lines, profile) : []), [open, lines, profile]);
  const button =
    'rounded border px-2 py-1 hover:bg-blue-100 dark:hover:bg-gray-700 disabled:opacity-50';
  const range = ({ start, end }) => start.toFixed(2) + '–' + end.toFixed(2) + ' s';
  const reversible = undo.filter(({ after }) => lines.includes(after));
  const last = reversible.at(-1);
  return (
    <div className="m-2 rounded border border-gray-300 p-2 text-xs dark:border-gray-600">
      <div className="flex items-center gap-2">
        <button className={button} aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Hide timing review' : 'Check line timing'}
        </button>
        {last && (
          <button
            className={button}
            disabled={saving}
            onClick={() => {
              onChange(lines.indexOf(last.after), last.original);
              setUndo(reversible.slice(0, -1));
            }}
          >
            Undo last timing change
          </button>
        )}
      </div>
      {open && (
        <>
          <p role="status" className="my-2">
            {changes.length
              ? 'Compare the current and suggested vocal boundaries. Apply individual changes, then Save to keep them.'
              : 'No clear timing changes found.'}
          </p>
          <div className="max-h-48 overflow-y-auto">
            {changes.map(({ before, after, index }) => (
              <div
                key={before._id ?? index}
                className="flex flex-wrap items-center gap-2 border-t py-2"
              >
                <span className="min-w-40 flex-1">
                  {index + 1}. {before.text}
                </span>
                <button className={button} onClick={() => onPlay(before.start, before.end)}>
                  ▶ Current {range(before)}
                </button>
                <button className={button} onClick={() => onPlay(after.start, after.end)}>
                  ▶ Suggested {range(after)}
                </button>
                <button
                  className="rounded bg-blue-600 px-2 py-1 text-white hover:bg-blue-700"
                  disabled={saving}
                  onClick={() => {
                    setUndo([...reversible, { original: lines[index], after }]);
                    onChange(index, after);
                  }}
                >
                  {after.words ? 'Apply and scale word times' : 'Apply timing'}
                </button>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
