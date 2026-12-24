import { alignPhraseEdges, vocalActivity } from './vocalSegmentation.js';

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

// An adjacent pair can share a timestamp in the middle of either phrase.
// Only split across a sustained quiet interval with singing on both sides.
function sharedBreaks({ rms, hopSec, silentFrac }) {
  const voiced = vocalActivity(rms, silentFrac);
  if (!voiced) return null;
  const breaks = [];
  let run = 0;
  for (let i = 0; i < rms.length; ) {
    if (voiced(i)) {
      run++;
      i++;
      continue;
    }
    const gap = i;
    while (i < rms.length && !voiced(i)) i++;
    if (run * hopSec >= 0.3 && (i - gap) * hopSec >= 0.5) {
      let attack = i;
      while ((attack - i) * hopSec < 0.3 && voiced(attack)) attack++;
      if ((attack - i) * hopSec >= 0.3)
        breaks.push({
          end: Number((gap * hopSec).toFixed(3)),
          start: Number((i * hopSec).toFixed(3)),
        });
    }
    run = 0;
  }
  return { breaks, voiced };
}

function safeLine(line) {
  return (
    !line.word_timing &&
    !line.backup &&
    !line.isBackup &&
    !String(line.singer).startsWith('backup') &&
    line.singer !== 'duet'
  );
}

function minimumDuration(line) {
  return Math.max(1, line.text.trim().split(/\s+/).length / 8);
}

function splitSharedEdges(sorted, aligned, profile) {
  const partners = new Map();
  const activity = sharedBreaks(profile);
  if (!activity) return partners;
  const { breaks: gaps, voiced } = activity;
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1],
      b = sorted[i];
    // Long transcription segments may contain several phrases. Avoid
    // stretching either one on the strength of one pause.
    if (
      a.end - a.start > 10 ||
      b.end - b.start > 10 ||
      !a.safe ||
      !b.safe ||
      a.singer !== b.singer ||
      b.start - a.end > 0.05 ||
      partners.has(i - 1)
    )
      continue;
    // Require sustained vocal energy across the suspect cut. A true
    // pause at the existing boundary must not move to another pause.
    const frame = Math.round(b.start / profile.hopSec);
    if (![frame - 2, frame - 1, frame, frame + 1].every(voiced)) continue;
    const choices = gaps.filter(
      ({ end, start }) =>
        Math.abs(end - a.end) <= 2.5 &&
        Math.abs(start - b.start) <= 2.5 &&
        (end >= a.end + 0.25 || start <= b.start - 0.25) &&
        end - a.start >= minimumDuration(a) &&
        b.end - start >= minimumDuration(b)
    );
    if (choices.length !== 1) continue;
    const { end, start } = choices[0];
    // Keep independent corrections to the outer edges of the pair.
    const left = aligned[i - 1].start;
    const right = aligned[i].end;
    if (end - left < minimumDuration(a) || right - start < minimumDuration(b)) continue;
    if (a.words && !retimeWords(a, left, end)) continue;
    if (b.words && !retimeWords(b, start, right)) continue;
    aligned[i - 1] = { ...a, start: left, end };
    aligned[i] = { ...b, start, end: right };
    partners.set(i - 1, i);
    partners.set(i, i - 1);
  }
  return partners;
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
  const aligned = [...alignPhraseEdges(sorted, profile.rms, { ...profile, reviewStarts: true })];
  const suggestions = [];
  let previousEnd = 0;
  sorted.forEach((line, i) => {
    const overlap = previousEnd > line.start || sorted[i + 1]?.start < line.end;
    previousEnd = Math.max(previousEnd, line.end);
    line.safe = !overlap && safeLine(line);
  });
  // A long release without another confirmed attack can be backing vocals.
  aligned.forEach(({ end }, i) => {
    const line = sorted[i];
    if ((i === sorted.length - 1 || line.end - line.start >= 6) && end > line.end + 1)
      aligned[i] = { ...aligned[i], end: line.end };
  });
  const partners = splitSharedEdges(sorted, aligned, profile);
  sorted.forEach((line, i) => {
    if (!line.safe) return;
    const { start, end } = aligned[i];
    if (end - start < minimumDuration(line)) return;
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
    suggestions.push({
      index: line.index,
      before: line,
      after: updated,
      partner: sorted[partners.get(i)]?.index,
    });
  });
  return suggestions;
}
