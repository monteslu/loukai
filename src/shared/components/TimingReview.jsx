import { useMemo, useState } from 'react';
import { reviewTiming } from '../creator/reviewTiming.js';

export function TimingReview({ lines, profile, onPlay, onChange, saving }) {
  const [open, setOpen] = useState(false);
  const [undo, setUndo] = useState([]);
  const changes = useMemo(() => (open ? reviewTiming(lines, profile) : []), [open, lines, profile]);
  // Display both sides of a shared cut in one decision. Never apply half
  // of a pair, even if the other line has been edited since the last review.
  const byIndex = new Map(changes.map((change) => [change.index, change]));
  const groups = changes.flatMap((change) => {
    if (change.partner == null) return [[change]];
    const other = byIndex.get(change.partner);
    return other?.partner === change.index && change.before.start < other.before.start
      ? [[change, other]]
      : [];
  });
  const button =
    'rounded border px-2 py-1 hover:bg-blue-100 dark:hover:bg-gray-700 disabled:opacity-50';
  const range = ({ start, end }) => start.toFixed(2) + '–' + end.toFixed(2) + ' s';
  // Undoing a later pair can make a previous pair reversible again.
  const lastIndex = undo.findLastIndex((group) =>
    group.every(({ after }) => lines.includes(after))
  );
  const last = undo[lastIndex];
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
              for (const { after, original } of last) onChange(lines.indexOf(after), original);
              setUndo(undo.slice(0, lastIndex));
            }}
          >
            Undo last timing change
          </button>
        )}
      </div>
      {open && (
        <>
          <p role="status" className="my-2">
            {groups.length
              ? 'Compare the current and suggested vocal boundaries. Review each change, then Save to keep it.'
              : 'No clear timing changes found.'}
          </p>
          <div className="max-h-48 overflow-y-auto">
            {groups.map((group) => {
              const pair = group.length === 2;
              const words = group.some(({ after }) => after.words);
              return (
                <div key={group[0].before._id ?? group[0].index} className="border-t py-2">
                  {pair && (
                    <p className="font-semibold">Shared boundary · review both lines together</p>
                  )}
                  {group.map(({ before, after, index }) => (
                    <div key={index} className="flex flex-wrap items-center gap-2 py-1">
                      <span className="min-w-40 flex-1">
                        {index + 1}. {before.text}
                      </span>
                      <button className={button} onClick={() => onPlay(before.start, before.end)}>
                        ▶ Current {range(before)}
                      </button>
                      <button className={button} onClick={() => onPlay(after.start, after.end)}>
                        ▶ Suggested {range(after)}
                      </button>
                    </div>
                  ))}
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    {pair && (
                      <button
                        className={button}
                        onClick={() =>
                          onPlay(
                            Math.max(
                              group[0].before.start,
                              Math.min(group[0].after.end, group[0].before.end) - 1
                            ),
                            Math.min(
                              group[1].before.end,
                              Math.max(group[1].after.start, group[1].before.start) + 1
                            )
                          )
                        }
                      >
                        ▶ Hear the transition
                      </button>
                    )}
                    <button
                      className="rounded bg-blue-600 px-2 py-1 text-white hover:bg-blue-700"
                      disabled={saving}
                      onClick={() => {
                        setUndo([
                          ...undo,
                          group.map(({ index, after }) => ({ original: lines[index], after })),
                        ]);
                        for (const { index, after } of group) onChange(index, after);
                      }}
                    >
                      {pair
                        ? words
                          ? 'Apply both and scale word times'
                          : 'Apply both lines'
                        : words
                          ? 'Apply and scale word times'
                          : 'Apply timing'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
