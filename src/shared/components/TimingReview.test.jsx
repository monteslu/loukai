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
