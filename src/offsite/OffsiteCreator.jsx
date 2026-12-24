import { useEffect, useRef, useState } from 'react';
// Browser-safe submodules only (the 'stem-mp4' barrel pulls in the Node-only reader).
// These deep paths are aliased to the package's writer.js / atoms.js in vite.config.js.
import StemPreview from './StemPreview.jsx';
import StemMp4Writer from 'stem-mp4/writer';
import * as Atoms from 'stem-mp4/atoms';
import {
  WHISPER_MODELS,
  WHISPER_LANGUAGES,
  DEMUCS_MODELS,
  encodeWav,
  assertHasAudioTrack,
  decodeFailure,
} from '../shared/creator/creatorAudio.js';
import { encodeWavToAac } from '../shared/creator/aacEncoder.js';
import { createKaraokeInWorker } from '../shared/creator/createKaraokeClient.js';
import { detectWebGpu } from '../shared/creator/creatorLibs.js';
import {
  STYLES,
  Spinner,
  ErrorDisplay,
  StemProgressBars,
  IndeterminateProgress,
  ENCODED_STEMS,
} from '../shared/components/creatorUi.jsx';

/**
 * Offsite WebGPU creator (creator.loukai.com). A STANDALONE static app: it runs
 * the SAME compute engine as the loukai desktop creator (createKaraoke + creatorLibs),
 * but with no Node backend — so instead of POSTing stems to a server, it muxes the
 * .stem.mp4 IN THE BROWSER (StemMp4Writer returns a buffer) and offers it as a download.
 * The user then imports that file into loukai's web admin ("Import a .stem.mp4").
 *
 * Why this exists: WebGPU needs a secure context. A phone on http://<LAN-IP> has none →
 * it commands the host instead (the in-app host-create path). This offsite app is the
 * OTHER escape hatch: an HTTPS page that runs WebGPU on the visitor's OWN device — handy
 * when there's no loukai host running, or to offload creation to a beefier machine.
 *
 * Asset hosting: createKaraoke/creatorLibs fetch /webgpu-assets/* + /webgpu-models/*
 * (same-origin). The offsite deployment must serve those paths too (see docs).
 */

export default function OffsiteCreator() {
  const [gpu, setGpu] = useState('checking'); // checking | available | unavailable
  const [fileName, setFileName] = useState('');
  const [dragActive, setDragActive] = useState(false);
  const [status, setStatus] = useState('idle'); // idle|separating|transcribing|pitch|saving|done|error
  const [stemProgress, setStemProgress] = useState({});
  const [encodeProgress, setEncodeProgress] = useState({});
  const [transcribeInfo, setTranscribeInfo] = useState('');
  const [lyrics, setLyrics] = useState([]);
  const [logLines, setLogLines] = useState([]);
  const [error, setError] = useState(null);
  const [songTitle, setSongTitle] = useState('');
  const [songArtist, setSongArtist] = useState('');
  const [downloadUrl, setDownloadUrl] = useState(null);
  const [output, setOutput] = useState(null);
  // Settings (subset of the in-app creator — sane defaults; this audience is casual).
  const [asrModel, setAsrModel] = useState('onnx-community/whisper-large-v3-turbo_timestamped');
  const [demucsModel, setDemucsModel] = useState('htdemucs');
  const [language, setLanguage] = useState('en');
  const [enableCrepe, setEnableCrepe] = useState(true);

  const fileRef = useRef(null);
  const selectedFileRef = useRef(null);
  const logEnd = useRef(null);

  const log = (m) =>
    setLogLines((p) => [...p.slice(-150), `${new Date().toLocaleTimeString()}  ${m}`]);

  useEffect(() => {
    detectWebGpu().then((ok) => {
      setGpu(ok ? 'available' : 'unavailable');
      log(
        ok
          ? 'WebGPU available ✓'
          : 'WebGPU unavailable — Stem MP4 playback and downloads are available'
      );
    });
  }, []);

  useEffect(() => {
    if (logEnd.current) logEnd.current.scrollTop = logEnd.current.scrollHeight;
  }, [logLines]);

  // Revoke any object URL when it changes/unmounts (avoid leaking blobs).
  useEffect(() => {
    return () => {
      if (downloadUrl) URL.revokeObjectURL(downloadUrl);
    };
  }, [downloadUrl]);

  // 44.1k offline decode: htdemucs is trained at 44.1k (a device-rate context fed
  // it slow audio), and OfflineAudioContext doesn't leak a live AudioContext.
  async function decodeAudio(file) {
    const arr = await file.arrayBuffer();
    assertHasAudioTrack(arr, file.name);
    const ctx = new OfflineAudioContext(2, 1, 44100);
    let buf;
    try {
      buf = await ctx.decodeAudioData(arr);
    } catch (e) {
      throw decodeFailure(file.name, e);
    }
    const left = buf.getChannelData(0);
    const right = buf.numberOfChannels > 1 ? buf.getChannelData(1) : buf.getChannelData(0);
    return {
      left: Float32Array.from(left),
      right: Float32Array.from(right),
      sampleRate: buf.sampleRate,
      duration: buf.duration,
    };
  }

  function onFileSelect(dropped = null) {
    const file = dropped || fileRef.current?.files?.[0];
    if (!file) return;
    if (/\.stem\.mp4$/i.test(file.name)) {
      selectedFileRef.current = null;
      setFileName('');
      setLyrics([]);
      setError(null);
      setOutput(file);
      setDownloadUrl(URL.createObjectURL(file));
      setStatus('done');
      return;
    }
    selectedFileRef.current = file;
    setFileName(file.name);
    setOutput(null);
    setDownloadUrl(null);
    setError(null);
    setStatus('idle');
    setLyrics([]);
    // Prefill title/artist from "Artist - Title.ext".
    const base = file.name.replace(/\.[^.]+$/, '');
    const dash = base.match(/^(.+?)\s*-\s*(.+)$/);
    setSongArtist(dash ? dash[1].trim() : '');
    setSongTitle(dash ? dash[2].trim() : base);
  }

  function onDrop(e) {
    e.preventDefault();
    setDragActive(false);
    const f = e.dataTransfer?.files?.[0];
    if (f) onFileSelect(f);
  }

  async function run() {
    const file = selectedFileRef.current || fileRef.current?.files?.[0];
    if (!file || gpu !== 'available') return;
    setStatus('separating');
    setError(null);
    setLyrics([]);
    setStemProgress({});
    setOutput(null);
    setDownloadUrl(null);
    try {
      log(`decoding ${file.name} …`);
      const audio = await decodeAudio(file);
      const device = 'webgpu';

      // Compute runs in the creator WORKER (separation + Whisper + CREPE off the
      // UI thread); the runtime libs load inside it, their logs stream via onLog.
      const created = await createKaraokeInWorker(
        { audio },
        { asrModel, demucsModel, ftAvailable: false, device, language, enableCrepe },
        {
          onPhase: (p) => setStatus(p),
          onLog: log,
          onStemProgress: (p) => setStemProgress((prev) => ({ ...prev, ...p })),
          onTranscribeInfo: setTranscribeInfo,
          onLyricsPreview: setLyrics,
          onRtf: () => {},
        }
      );

      // --- Encode stems → AAC, mux the .stem.mp4 IN-BROWSER, offer a download. ---
      setStatus('encoding');
      setEncodeProgress({});
      log('encoding stems to AAC (ffmpeg-wasm) …');
      const result = created.stems;
      const sr = audio.sampleRate;
      const wavBlobs = {
        master: encodeWav(audio.left, audio.right, sr),
        drums: encodeWav(result.drums.left, result.drums.right, sr),
        bass: encodeWav(result.bass.left, result.bass.right, sr),
        other: encodeWav(result.other.left, result.other.right, sr),
        vocals: encodeWav(result.vocals.left, result.vocals.right, sr),
      };
      // CONCURRENT on the encoder worker pool (see aacEncoder.js).
      const stemKeys = Object.keys(wavBlobs);
      const encoded = await Promise.all(
        stemKeys.map((k) =>
          encodeWavToAac(wavBlobs[k], {
            onProgress: (frac) => setEncodeProgress((p) => ({ ...p, [k]: frac })),
          })
        )
      );
      setStatus('saving');
      const aac = {};
      stemKeys.forEach((k, i) => {
        aac[k] = encoded[i];
      });

      const artist = songArtist.trim();
      const title = songTitle.trim() || file.name.replace(/\.[^.]+$/, '');
      log('muxing .stem.mp4 in the browser …');
      const written = await StemMp4Writer.write({
        stemsAac: { drums: aac.drums, bass: aac.bass, other: aac.other, vocals: aac.vocals },
        mixdownAac: aac.master,
        metadata: { title, artist, key: created.key || undefined },
        lyricsData: created.lyrics?.lines?.length ? { lines: created.lyrics.lines } : undefined,
        encoderDelaySamples: 1024, // ffmpeg-wasm aac priming
      });
      let bytes = written.data;

      // Pitch track (best-effort; key already went in via metadata). Browser buffer API.
      if (created.pitch?.data?.length) {
        try {
          bytes = Atoms.writeVpchAtomBuffer(bytes, created.pitch);
        } catch (e) {
          log(`pitch atom skipped (${e.message})`);
        }
      }

      const safe = (artist ? `${artist} - ${title}` : title).replace(/[<>:"/\\|?*]/g, '_');
      const name = `${safe}.stem.mp4`;
      const outputFile = new File([bytes], name, { type: 'audio/mp4' });
      setOutput(outputFile);
      setDownloadUrl(URL.createObjectURL(outputFile));
      setStatus('done');
      log(
        `✅ done — ${name} (${(bytes.length / 1e6).toFixed(1)} MB). Download + import into Loukai.`
      );
    } catch (e) {
      console.error(e);
      log(`ERROR: ${e.message}`);
      setError(e.message || 'Creation failed');
      setStatus('error');
    }
  }

  const busy = ['separating', 'transcribing', 'pitch', 'encoding', 'saving'].includes(status);

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900 text-gray-900 dark:text-white">
      <div className="max-w-3xl mx-auto p-6 flex flex-col gap-6">
        <header className="flex items-center justify-between flex-wrap gap-2">
          <div>
            <h1 className="text-2xl font-bold">Loukai Karaoke Creator ⚡</h1>
            <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
              Create a karaoke file on your device, or open a .stem.mp4 to play it here.
            </p>
          </div>
          <span
            className={`text-xs font-medium px-2.5 py-1 rounded-full ${
              gpu === 'available'
                ? 'bg-teal-100 dark:bg-teal-900/40 text-teal-700 dark:text-teal-300'
                : gpu === 'unavailable'
                  ? 'bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300'
                  : 'bg-gray-100 dark:bg-gray-800 text-gray-500'
            }`}
          >
            {gpu === 'available'
              ? '⚡ WebGPU'
              : gpu === 'unavailable'
                ? 'Playback only'
                : 'checking…'}
          </span>
        </header>

        {gpu === 'unavailable' && (
          <p role="status">
            Creating new stems needs WebGPU. Try a browser with hardware acceleration enabled. You
            can still open, play and download an existing Stem MP4 here.
          </p>
        )}
        <ErrorDisplay error={error} onDismiss={() => setError(null)} />

        {/* Drop zone */}
        <label
          onDragOver={(e) => {
            e.preventDefault();
            if (!busy) setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={busy ? (e) => e.preventDefault() : onDrop}
          className={`flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed p-10 text-center transition-colors cursor-pointer ${
            dragActive
              ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20'
              : 'border-gray-300 dark:border-gray-600 hover:border-blue-400 hover:bg-gray-100 dark:hover:bg-gray-800/50'
          } ${busy ? 'opacity-50 pointer-events-none' : ''}`}
        >
          <div className="text-4xl">{fileName ? '🎵' : '⬆️'}</div>
          <div className="font-medium">
            {fileName || 'Drop an audio file here, or click to browse'}
          </div>
          <div className="text-xs text-gray-500 dark:text-gray-400">
            mp3 · wav · flac · m4a · mp4 · .stem.mp4
          </div>
          <input
            ref={fileRef}
            type="file"
            accept=".mp3,.wav,.flac,.ogg,.m4a,.aac,.mp4,.mkv,.mov,.webm"
            className="hidden"
            disabled={busy}
            onChange={(e) => {
              onFileSelect();
              e.target.value = '';
            }}
          />
        </label>

        {status === 'done' && downloadUrl && output && (
          <div className={`${STYLES.card} flex flex-col gap-3`}>
            <div className="text-lg font-semibold text-green-700 dark:text-green-400">
              <span className="break-all">{output.name}</span>
            </div>
            <a href={downloadUrl} download={output.name} className={STYLES.btnPrimary}>
              Download .stem.mp4
            </a>
            <StemPreview key={downloadUrl} file={output} url={downloadUrl} />
            <p className="text-sm text-gray-600 dark:text-gray-400">
              Open Loukai → web admin → <strong>Create</strong> tab →{' '}
              <strong>Import a .stem.mp4</strong>, and choose this file to add it to your library.
            </p>
          </div>
        )}

        {(!output || fileName) && (
          <>
            {/* Title / Artist */}
            <div className={`${STYLES.card} grid grid-cols-1 sm:grid-cols-2 gap-2`}>
              <label className={STYLES.label}>
                Title
                <input
                  type="text"
                  value={songTitle}
                  onChange={(e) => setSongTitle(e.target.value)}
                  disabled={busy}
                  placeholder="Song title"
                  className={STYLES.input}
                />
              </label>
              <label className={STYLES.label}>
                Artist
                <input
                  type="text"
                  value={songArtist}
                  onChange={(e) => setSongArtist(e.target.value)}
                  disabled={busy}
                  placeholder="Artist"
                  className={STYLES.input}
                />
              </label>
            </div>

            {/* Settings (compact) */}
            <details className={STYLES.card}>
              <summary className="cursor-pointer font-medium">Settings</summary>
              <div className="mt-3 flex flex-col gap-3 text-sm">
                <label>
                  Separation model:
                  <select
                    className="ml-2 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-2 py-1"
                    value={demucsModel}
                    onChange={(e) => setDemucsModel(e.target.value)}
                    disabled={busy}
                  >
                    {DEMUCS_MODELS.filter((m) => m.kind !== 'ft').map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Transcription model:
                  <select
                    className="ml-2 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-2 py-1"
                    value={asrModel}
                    onChange={(e) => setAsrModel(e.target.value)}
                    disabled={busy}
                  >
                    {WHISPER_MODELS.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Language:
                  <select
                    className="ml-2 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-2 py-1"
                    value={language}
                    onChange={(e) => setLanguage(e.target.value)}
                    disabled={busy}
                  >
                    <option value="auto">Auto-detect</option>
                    {WHISPER_LANGUAGES.map(([code, label]) => (
                      <option key={code} value={code}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={enableCrepe}
                    onChange={(e) => setEnableCrepe(e.target.checked)}
                    disabled={busy}
                  />
                  Detect pitch + musical key
                </label>
              </div>
            </details>

            <button
              onClick={run}
              disabled={busy || !fileName || gpu !== 'available'}
              className={STYLES.btnPrimary}
            >
              {busy ? 'Working…' : 'Create Karaoke ⚡'}
            </button>
          </>
        )}
        {busy && (
          <div className={STYLES.card}>
            {status === 'separating' && (
              <StemProgressBars progress={stemProgress} label="Separating stems…" />
            )}
            {status === 'encoding' && (
              <StemProgressBars
                progress={encodeProgress}
                stems={ENCODED_STEMS}
                label="Encoding stems to AAC…"
              />
            )}
            {!['separating', 'encoding'].includes(status) && (
              <IndeterminateProgress
                label={
                  status === 'transcribing'
                    ? transcribeInfo || 'Transcribing vocals…'
                    : status === 'pitch'
                      ? 'Detecting pitch + key…'
                      : 'Muxing .stem.mp4…'
                }
              />
            )}
          </div>
        )}

        {lyrics.length > 0 && (
          <div className={`${STYLES.card} max-h-72 overflow-auto`}>
            <h3 className={STYLES.sectionTitle}>Lyrics</h3>
            <div className="text-sm space-y-0.5 font-mono">
              {lyrics.map((l, i) => (
                <div key={i} className="text-gray-700 dark:text-gray-300">
                  {l.start != null && (
                    <span className="text-gray-400 mr-2">[{l.start.toFixed(1)}]</span>
                  )}
                  {l.text}
                </div>
              ))}
            </div>
          </div>
        )}

        {logLines.length > 0 && (
          <div
            ref={logEnd}
            className="rounded-lg bg-gray-900 text-gray-100 p-3 text-xs font-mono h-40 overflow-auto"
          >
            {logLines.map((l, i) => (
              <div key={i} className="whitespace-pre-wrap break-all">
                {l}
              </div>
            ))}
          </div>
        )}

        {gpu === 'checking' && <Spinner message="Checking your GPU…" />}
      </div>
    </div>
  );
}
