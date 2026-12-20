import { useEffect, useRef, useState } from 'react';
import { extractTrack, getTrackCount } from 'stem-mp4/extractor';
import { readKaraAtomBuffer } from 'stem-mp4/atoms';
import { encodeWav } from '../shared/creator/creatorAudio.js';

// Decode only on demand. A single native player handles transport and seeking.
// Sum the three backing tracks one at a time to bound peak memory on phones.
async function backingTrack(bytes, signal) {
  const ctx = new OfflineAudioContext(2, 1, 44100);
  let mix;
  for (const index of [1, 2, 3]) {
    signal.throwIfAborted();
    const data = extractTrack(bytes, index);
    // eslint-disable-next-line no-await-in-loop -- avoid retaining four decoded tracks at once
    const decoded = await ctx.decodeAudioData(data.slice().buffer);
    signal.throwIfAborted();
    mix ??= [new Float32Array(decoded.length), new Float32Array(decoded.length)];
    for (const [channel, output] of mix.entries()) {
      const input = decoded.getChannelData(Math.min(channel, decoded.numberOfChannels - 1));
      const length = Math.min(output.length, input.length);
      for (let i = 0; i < length; i++) output[i] += input[i];
    }
  }
  return encodeWav(mix[0], mix[1], ctx.sampleRate);
}

export default function StemPreview({ file, url }) {
  const audio = useRef(null);
  const task = useRef(null);
  const [time, setTime] = useState(0);
  const [lines, setLines] = useState([]);
  const [canMute, setCanMute] = useState(false);
  const [busy, setBusy] = useState(false);
  const [muted, setMuted] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    const state = { signal: controller.signal };
    task.current = state;
    file
      .arrayBuffer()
      .then((buffer) => {
        if (state.signal.aborted) return;
        const bytes = new Uint8Array(buffer);
        const kara = readKaraAtomBuffer(bytes);
        if (Array.isArray(kara?.lines)) {
          setLines(
            kara.lines.filter(
              (line) =>
                typeof line?.text === 'string' &&
                Number.isFinite(line.start) &&
                Number.isFinite(line.end)
            )
          );
        }
        // Loukai's five-track NI order is master, drums, bass, other, vocals.
        if (getTrackCount(bytes) === 5) setCanMute(true);
        else setError('This file has no five-track stem mix. Playing the original audio.');
      })
      .catch(() => {
        if (!state.signal.aborted)
          setError('Could not read the stem data. Try the original audio below.');
      });
    return () => {
      controller.abort();
      if (state.backing) URL.revokeObjectURL(state.backing);
    };
  }, [file]);

  async function toggleVocal() {
    const state = task.current;
    setBusy(true);
    try {
      if (!state.backing) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const wav = await backingTrack(bytes, state.signal);
        if (state.signal.aborted) return;
        state.backing = URL.createObjectURL(wav);
      }
      const player = audio.current;
      const position = player.currentTime;
      const resume = !player.paused;
      player.src = muted ? url : state.backing;
      player.currentTime = position;
      setMuted(!muted);
      if (resume) await player.play().catch(() => setError('Press play to resume.'));
    } catch {
      if (!state.signal.aborted)
        setError('Could not decode the backing tracks. The original file is still available.');
    } finally {
      if (!state.signal.aborted) setBusy(false);
    }
  }

  const line = lines.find((l) => l.start <= time && l.end > time);
  return (
    <div className="flex flex-col gap-3">
      {lines.length > 0 && (
        <div className="rounded-lg bg-gray-900 p-4 text-center text-xl text-white">
          {line?.text.split(/\s+/).map((word, i) => {
            const span = line.words?.timings?.[i];
            const active = span && time - line.start >= span[0] && time - line.start < span[1];
            return (
              <span key={i} className={active ? 'text-yellow-300' : ''}>
                {word}{' '}
              </span>
            );
          }) ?? '♪'}
        </div>
      )}
      {error && <p role="status">{error}</p>}
      <audio
        ref={audio}
        controls
        preload="metadata"
        src={url}
        className="w-full"
        aria-label="Karaoke preview"
        onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
        onError={() => setError('Audio preview unavailable. You can still download the MP4.')}
      />
      {canMute && (
        <button className="rounded-lg border p-2" disabled={busy} onClick={toggleVocal}>
          {busy ? 'Preparing backing track…' : muted ? 'Restore vocals' : 'Mute vocals'}
        </button>
      )}
    </div>
  );
}
