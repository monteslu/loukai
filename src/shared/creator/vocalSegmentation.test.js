import { describe, it, expect } from 'vitest';
import { alignPhraseEdges } from './vocalSegmentation.js';

const line = (start, end) => ({ start, end, text: 'first second third fourth' });
function align(lines, ...ranges) {
  const rms = new Float32Array(300);
  for (const [start, end] of ranges) rms.fill(1, start * 10, end * 10);
  return alignPhraseEdges(lines, rms, { hopSec: 0.1, silentFrac: 0.08, duration: 30 });
}

describe('individual lyric boundaries', () => {
  it('trims pauses and recovers sustained singing by two seconds on either side', () => {
    const original = [line(1, 9), line(14, 17), line(24, 28)];
    expect(align(original, [3, 7], [12, 19], [22, 26])).toEqual([
      line(3, 7),
      line(12, 19),
      line(22, 26),
    ]);
    expect(original[0]).toEqual(line(1, 9));
  });
  it('does not steal the next phrase, bridge a breath or move to a transient', () => {
    const lines = [line(3, 6), line(6, 9)];
    expect(align(lines, [3, 9])).toEqual(lines);
    expect(align([line(5, 8)], [3, 4], [5, 8], [9, 10])).toEqual([line(5, 8)]);
    expect(align([line(3, 9)], [4, 4.1])).toEqual([line(3, 9)]);
    expect(align([line(3, 9)])).toEqual([line(3, 9)]);
    expect(align([line(4, 8)], [1, 11])).toEqual([line(4, 8)]);
  });
  it('ignores a short dropout or spike but keeps separate phrases distinct', () => {
    expect(align([line(5, 8)], [3, 4], [4.1, 8])).toEqual([line(3, 8)]);
    expect(align([line(3, 8)], [3.5, 3.6], [5, 8])).toEqual([line(5, 8)]);
    expect(align([line(5, 8)], [3, 4.5], [5, 8])).toEqual([line(5, 8)]);
  });
  it('handles the first and final audio bins', () => {
    expect(align([line(2, 5), line(24, 28)], [0, 5], [24, 30])).toEqual([line(0, 5), line(24, 30)]);
  });
});
