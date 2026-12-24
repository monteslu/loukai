import { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { TimingReview } from './TimingReview.jsx';
import { vocalProfile, reviewTiming } from '../creator/reviewTiming.js';

const silent = new Float32Array(1000);
const right = new Float32Array(1000).fill(0.6, 300, 700);
const profile = vocalProfile({
  numberOfChannels: 2,
  sampleRate: 100,
  length: 1000,
  duration: 10,
  getChannelData: (i) => (i ? right : silent),
});
const line = {
  text: 'one two three four',
  start: 1,
  end: 9,
  singer: 'B',
  _id: 'test',
  words: {
    timings: [
      [0, 2],
      [2, 4],
      [4, 6],
      [6, 8],
    ],
  },
};

it('uses both vocal channels and preserves text, singer and relative word positions', () => {
  const [change] = reviewTiming([line], profile);
  expect(change.after).toEqual({
    ...line,
    start: 3,
    end: 7,
    words: {
      timings: [
        [0, 1],
        [1, 2],
        [2, 3],
        [3, 4],
      ],
    },
  });
  expect(line.start).toBe(1);
  expect(line.words.timings[0]).toEqual([0, 2]);
});

it('skips overlapping singers, backup parts, disabled lines and incompatible timings', () => {
  for (const override of [
    { singer: 'duet' },
    { singer: 'backup:PA' },
    { disabled: true },
    { words: { timings: [[0, 1]] } },
    { words: [{ start: 2, end: 4 }] },
  ]) {
    expect(reviewTiming([{ ...line, ...override }], profile)).toEqual([]);
  }
  expect(reviewTiming([line, { ...line, start: 4, end: 6 }], profile)).toEqual([]);
});

it('auditions both ranges without edits, applies on request and undoes exactly', () => {
  const play = vi.fn(),
    update = vi.fn();
  function Editor() {
    const [lines, setLines] = useState([line]);
    return (
      <TimingReview
        lines={lines}
        profile={profile}
        onPlay={play}
        onChange={(index, change) => {
          update(index, change);
          setLines([change]);
        }}
      />
    );
  }
  render(<Editor />);
  fireEvent.click(screen.getByText('Check line timing'));
  fireEvent.click(screen.getByText(/Current 1.00/));
  fireEvent.click(screen.getByText(/Suggested 3.00/));
  expect(play.mock.calls).toEqual([
    [1, 9],
    [3, 7],
  ]);
  expect(update).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Apply and scale word times'));
  expect(update).toHaveBeenCalledWith(0, expect.objectContaining({ start: 3, end: 7 }));
  expect(screen.getByText(/No clear/)).toBeInTheDocument();
  fireEvent.click(screen.getByText(/Undo last/));
  expect(update.mock.calls[1][1]).toBe(line);
});

it('looks past a previous line tail in editor review but protects an isolated first word', () => {
  const lines = [
    { text: 'previous', start: 0, end: 3 },
    { text: 'next line', start: 3, end: 7 },
  ];
  const rms = new Float32Array(100).fill(1, 0, 32).fill(1, 38, 70);
  const review = () => reviewTiming(lines, { ...profile, rms }).find((c) => c.index === 1);
  expect(review().after.start).toBe(3.8);
  rms.fill(0, 24, 30);
  expect(review()).toBeUndefined();
  rms.fill(1, 24, 35);
  expect(review()).toBeUndefined();
});

it('does not extend the final line far into sustained trailing audio', () => {
  const rms = new Float32Array(100).fill(1, 10, 86);
  expect(reviewTiming([{ start: 1, end: 7, text: 'final line' }], { ...profile, rms })).toEqual([]);
});

const adjacent = [
  { text: 'first', start: 0, end: 3 },
  { text: 'second', start: 3, end: 8 },
  { text: 'third', start: 8, end: 13 },
];
const connected = {
  ...profile,
  duration: 13,
  rms: new Float32Array(130).fill(1).fill(0, 40, 47).fill(0, 90, 97),
};

it('moves shared boundaries in either direction and keeps relative word times valid', () => {
  const lines = [{ ...adjacent[0], words: { timings: [[0, 3]] } }, adjacent[1]];
  const changes = reviewTiming(lines, connected);
  expect(changes.map((c) => [c.index, c.partner, c.after.start, c.after.end])).toEqual([
    [0, 1, 0, 4],
    [1, 0, 4.7, 9],
  ]);
  expect(changes[0].after.words.timings).toEqual([[0, 4]]);
  const late = [
    { ...adjacent[0], end: 5.5 },
    { ...adjacent[1], start: 5.5 },
  ];
  expect(reviewTiming(late, connected).map((c) => [c.after.start, c.after.end])).toEqual([
    [0, 4],
    [4.7, 9],
  ]);
});

it('avoids pairing different singers, malformed words, long segments or ambiguous gaps', () => {
  const pair = (lines, p = connected) => reviewTiming(lines, p).some((c) => c.partner != null);
  for (const override of [
    { singer: 'B' },
    { backup: true },
    { words: { timings: [[0, 10]] } },
    { end: 14 },
  ]) {
    expect(pair([adjacent[0], { ...adjacent[1], ...override }])).toBe(false);
  }
  const rms = connected.rms.slice().fill(0, 13, 20);
  expect(pair(adjacent.slice(0, 2), { ...connected, rms })).toBe(false);
  expect(pair(adjacent.slice(0, 2), { ...connected, rms: new Float32Array(130) })).toBe(false);
});

it('previews a shared transition, then undoes consecutive pairs in reverse order', () => {
  const play = vi.fn();
  const update = vi.fn();
  function Editor() {
    const [lines, setLines] = useState(adjacent);
    return (
      <TimingReview
        lines={lines}
        profile={connected}
        onPlay={play}
        onChange={(idx, change) => {
          update(idx, change);
          setLines((old) => old.map((l, i) => (i === idx ? change : l)));
        }}
      />
    );
  }
  render(<Editor />);
  fireEvent.click(screen.getByText('Check line timing'));
  fireEvent.click(screen.getByText(/Hear the transition/));
  expect(play).toHaveBeenCalledWith(2, 5.7);
  expect(update).not.toHaveBeenCalled();
  for (let n = 0; n < 2; n++) fireEvent.click(screen.getByText('Apply both lines'));
  expect(update.mock.calls.map(([i]) => i)).toEqual([0, 1, 1, 2]);
  for (let n = 0; n < 2; n++) fireEvent.click(screen.getByText(/Undo last/));
  expect(update.mock.calls.slice(4).map(([i]) => i)).toEqual([1, 2, 0, 1]);
  expect(update.mock.calls[7][1]).toBe(adjacent[1]);
  expect(screen.queryByText(/Undo last/)).toBeNull();
});

it('never restores half of a pair after a manual edit', () => {
  function Editor() {
    const [lines, setLines] = useState(adjacent.slice(0, 2));
    return (
      <>
        <button onClick={() => setLines((old) => [{ ...old[0], text: 'manual' }, old[1]])}>
          Change first line
        </button>
        <TimingReview
          lines={lines}
          profile={connected}
          onChange={(idx, change) => setLines((old) => old.map((l, i) => (i === idx ? change : l)))}
        />
      </>
    );
  }
  render(<Editor />);
  fireEvent.click(screen.getByText('Check line timing'));
  fireEvent.click(screen.getByText('Apply both lines'));
  expect(screen.getByText(/Undo last/)).toBeInTheDocument();
  fireEvent.click(screen.getByText('Change first line'));
  expect(screen.queryByText(/Undo last/)).toBeNull();
});
