import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { readKaraAtomBuffer } from 'stem-mp4/atoms';
import { extractTrack } from 'stem-mp4/extractor';
import StemPreview from './StemPreview.jsx';

vi.mock('stem-mp4/atoms', () => ({ readKaraAtomBuffer: vi.fn() }));
vi.mock('stem-mp4/extractor', () => ({
  getTrackCount: () => 5,
  extractTrack: vi.fn(() => new Uint8Array(8)),
}));
const file = { arrayBuffer: async () => new ArrayBuffer(4) };
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('a failed decode keeps the original playable and reports the preview error', async () => {
  readKaraAtomBuffer.mockReturnValue({ lines: [] });
  vi.stubGlobal(
    'OfflineAudioContext',
    class {
      async decodeAudioData() {
        throw new Error('unsupported');
      }
    }
  );
  render(<StemPreview file={file} url="blob:original" />);
  fireEvent.click(await screen.findByText('Mute vocals'));
  expect(await screen.findByRole('status')).toHaveTextContent('Could not decode');
  expect(screen.getByLabelText('Karaoke preview')).toHaveAttribute('src', 'blob:original');
});

test('previews timed lyrics and uses only the three instrumental tracks without moving the playhead', async () => {
  readKaraAtomBuffer.mockReturnValue({
    lines: [
      {
        start: 1,
        end: 3,
        text: 'One two',
        words: {
          timings: [
            [0, 1],
            [1, 2],
          ],
        },
      },
    ],
  });
  const revoke = vi.fn();
  vi.stubGlobal('URL', { createObjectURL: () => 'blob:backing', revokeObjectURL: revoke });
  vi.stubGlobal(
    'OfflineAudioContext',
    class {
      async decodeAudioData() {
        return { length: 4, numberOfChannels: 1, getChannelData: () => new Float32Array(4) };
      }
    }
  );
  extractTrack.mockClear();
  const { unmount } = render(<StemPreview file={file} url="blob:original" />);
  const player = screen.getByLabelText('Karaoke preview');
  await screen.findByText('Mute vocals');
  player.currentTime = 2.3;
  fireEvent.timeUpdate(player);
  expect(screen.getByText('two')).toHaveClass('text-yellow-300');
  fireEvent.click(screen.getByText('Mute vocals'));
  await waitFor(() => expect(player).toHaveAttribute('src', 'blob:backing'));
  expect(extractTrack.mock.calls.map((call) => call[1])).toEqual([1, 2, 3]);
  expect(player.currentTime).toBe(2.3);
  fireEvent.click(screen.getByText('Restore vocals'));
  expect(player).toHaveAttribute('src', 'blob:original');
  unmount();
  expect(revoke).toHaveBeenCalledWith('blob:backing');
});
