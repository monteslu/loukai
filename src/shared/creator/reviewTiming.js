import { alignPhraseEdges } from './vocalSegmentation.js';

// Keep only ten RMS values per second after the editor releases its AudioBuffer.
export function vocalProfile(buffer) {
  const hop = Math.round(buffer.sampleRate / 10);
  const rms = new Float32Array(Math.ceil(buffer.length / hop));
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const samples = buffer.getChannelData(ch);
    for (let i = 0; i < rms.length; i++) {
      const start = i * hop;
      const end = Math.min(start + hop, samples.length);
      let sum = 0;
      for (let j = start; j < end; j++) sum += samples[j] * samples[j];
      rms[i] = Math.max(rms[i], Math.sqrt(sum / (end - start)));
    }
  }
  return { rms, hopSec: hop / buffer.sampleRate, duration: buffer.duration, silentFrac: 0.08 };
}

function retimeWords(line, start, end) {
  const spans = line.words?.timings;
  if (!Array.isArray(spans) || spans.length !== line.text.trim().split(/\s+/).length) return null;
  const length = line.end - line.start;
  const scale = (value) => Math.round((value / length) * (end - start) * 1000) / 1000;
  const timings = [];
  for (const span of spans) {
    if (!Array.isArray(span) || span.length !== 2 || !span.every(Number.isFinite)) return null;
    const [a, b] = span;
    if (a < 0 || b > length + 1e-6 || scale(a) >= scale(b)) return null;
    timings.push([scale(a), scale(b)]);
  }
  return { ...line.words, timings };
}

export function reviewTiming(lines, profile) {
  // A mixed vocal stem cannot identify who is singing during a duet.
  const sorted = lines
    .map((line, index) => ({
      ...line,
      index,
      start: line.start ?? line.startTimeSec,
      end: line.end ?? line.endTimeSec,
    }))
    .filter(
      (l) =>
        !l.disabled &&
        !l.isDisabled &&
        Number.isFinite(l.start) &&
        Number.isFinite(l.end) &&
        l.end > l.start &&
        l.text?.trim()
    )
    .sort((a, b) => a.start - b.start);
  const aligned = alignPhraseEdges(sorted, profile.rms, { ...profile, reviewStarts: true });
  const suggestions = [];
  let previousEnd = 0;
  sorted.forEach((line, i) => {
    const overlap = previousEnd > line.start || sorted[i + 1]?.start < line.end;
    previousEnd = Math.max(previousEnd, line.end);
    if (
      line.word_timing ||
      overlap ||
      line.backup ||
      line.isBackup ||
      String(line.singer).startsWith('backup') ||
      line.singer === 'duet'
    )
      return;
    const { start } = aligned[i];
    // A final sustained fade can be reverb or accompaniment bleed.
    const end =
      i === sorted.length - 1 && aligned[i].end > line.end + 1 ? line.end : aligned[i].end;
    if (Math.max(Math.abs(start - line.start), Math.abs(end - line.end)) < 0.25) return;
    const original = lines[line.index];
    const updated = { ...original, start, end };
    if ('startTimeSec' in original) updated.startTimeSec = start;
    if ('endTimeSec' in original) updated.endTimeSec = end;
    if ('startTime' in original) updated.startTime = start;
    if ('endTime' in original) updated.endTime = end;
    if (line.words) {
      updated.words = retimeWords(line, start, end);
      if (!updated.words) return;
    }
    suggestions.push({ index: line.index, before: line, after: updated });
  });
  return suggestions;
}
