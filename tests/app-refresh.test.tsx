// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../src/client/App';
import type { AppState } from '../src/shared/types';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const skill = (name: string) => ({ kind: 'skill' as const, id: `skill:${name}`, name, relativePath: name, destinationName: name });
const state = (...active: string[]): AppState => ({
  entries: ['one', 'two', 'three'].map(skill),
  initialSelection: active.map((name) => `skill:${name}`),
  baselineSelection: active.map((name) => `skill:${name}`),
  baselineResolvedSkills: active.map((name) => ({ entryId: `skill:${name}`, sourceRelativePath: name, destinationName: name })),
  targets: [{ kind: 'wsl', path: 'wsl', available: true }],
  repositoryPath: 'repo', syncing: false, targetDrift: false, csrfToken: 'x',
});
const checked = (name: string) => screen.getByRole('checkbox', { name: new RegExp(`^.?${name}`) }).getAttribute('aria-checked');

it('follows an agent sync on focus, but keeps pending checkbox changes', async () => {
  let current = state('one');
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(current))));
  render(<App />);
  await waitFor(() => expect(checked('one')).toBe('true'));

  current = state('one', 'two');
  fireEvent.focus(window);
  await waitFor(() => expect(checked('two')).toBe('true'));

  fireEvent.click(screen.getByRole('checkbox', { name: /one/ }));
  current = state('one', 'two', 'three');
  const calls = vi.mocked(fetch).mock.calls.length;
  fireEvent.focus(window);
  await waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBe(calls + 1));
  await screen.findByText('Unsynced changes');
  expect(checked('one')).toBe('false');
});
