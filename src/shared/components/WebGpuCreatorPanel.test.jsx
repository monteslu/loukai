import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import WebGpuCreatorPanel from './WebGpuCreatorPanel.jsx';

vi.mock('../hooks/useCreatorJob.js', () => ({ useCreatorJob: () => ({ job: null }) }));
afterEach(() => {
  vi.unstubAllGlobals();
  delete HTMLElement.prototype.scrollIntoView;
});

test('loads a saved timeout, validates edits and sends minutes on save and test', async () => {
  const creator = {
    getLLMSettings: vi.fn().mockResolvedValue({ timeoutMinutes: 8 }),
    saveLLMSettings: vi.fn(),
    testLLMConnection: vi.fn().mockResolvedValue({ success: true }),
  };
  vi.stubGlobal('kaiAPI', { creator });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  render(<WebGpuCreatorPanel />);
  fireEvent.click(screen.getByRole('button', { name: /settings/i }));
  fireEvent.click(screen.getByText(/LLM correction settings/));
  const field = screen.getByLabelText(/Request timeout/);
  await waitFor(() => expect(field).toHaveValue(8));
  const save = screen.getByRole('button', { name: 'Save' });
  const check = screen.getByRole('button', { name: 'Test connection' });
  for (const value of ['', '0', '61', '1.5']) {
    fireEvent.change(field, { target: { value } });
    expect(save).toBeDisabled();
    expect(check).toBeDisabled();
  }
  fireEvent.change(field, { target: { value: '10' } });
  fireEvent.click(save);
  fireEvent.click(check);
  expect(creator.saveLLMSettings).toHaveBeenCalledWith(
    expect.objectContaining({ timeoutMinutes: 10 })
  );
  expect(creator.testLLMConnection).toHaveBeenCalledWith(
    expect.objectContaining({ timeoutMinutes: 10 })
  );
  await screen.findByText('✓ OK');
});

test('web admin sends a numeric timeout when saving legacy settings', async () => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('kaiAPI', undefined);
  const request = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ model: 'local' }) });
  vi.stubGlobal('fetch', request);
  render(<WebGpuCreatorPanel />);
  fireEvent.click(screen.getByRole('button', { name: /settings/i }));
  fireEvent.click(screen.getByText(/LLM correction settings/));
  await screen.findByDisplayValue('local');
  const field = screen.getByLabelText(/Request timeout/);
  expect(field).toHaveValue(5);
  fireEvent.change(field, { target: { value: '10' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByText(/LLM settings saved/);
  const save = request.mock.calls.find(
    ([path, options]) => path === '/admin/creator/llm-settings' && options.method === 'POST'
  );
  expect(JSON.parse(save[1].body)).toMatchObject({ timeoutMinutes: 10 });
});
