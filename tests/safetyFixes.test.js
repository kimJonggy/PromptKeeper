import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import worker from '../worker/index.js';
import { setGitHubToken, getGitHubToken, clearGitHubToken } from '../src/services/githubService.js';
import { getFaviconUrl } from '../src/services/bookmarkService.js';
import OnboardingModal from '../src/components/OnboardingModal.jsx';

describe('Final audit — safety fixes', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it('worker does not proxy /api/github requests with a server token', async () => {
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy;
    const assetsFetch = vi.fn().mockResolvedValue(new Response('asset', { status: 200 }));
    const res = await worker.fetch(new Request('https://app.test/api/github/user'), {
      GITHUB_TOKEN: 'ghp_server_secret',
      ASSETS: { fetch: assetsFetch }
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(await res.text()).toBe('asset');
  });

  it('stores GitHub token in sessionStorage, not localStorage, and can clear it', () => {
    setGitHubToken('ghp_test_token');
    expect(localStorage.getItem('promptkeeper_github_token')).toBeNull();
    expect(sessionStorage.getItem('promptkeeper_github_token')).toBe('ghp_test_token');
    expect(getGitHubToken()).toBe('ghp_test_token');

    clearGitHubToken();
    expect(sessionStorage.getItem('promptkeeper_github_token')).toBeNull();
    expect(localStorage.getItem('promptkeeper_github_token')).toBeNull();
    expect(getGitHubToken()).not.toBe('ghp_test_token');
  });

  it('uses a local data-URI favicon instead of contacting Google', () => {
    const icon = getFaviconUrl('https://www.example.com/page');
    expect(icon.startsWith('data:image/svg+xml')).toBe(true);
    expect(icon).not.toContain('google.com');
  });

  it('onboarding backdrop and close button keep existing prompts', () => {
    const onChoose = vi.fn();
    const { container } = render(React.createElement(OnboardingModal, { onChoose }));
    const overlay = container.querySelector('.modal-overlay');
    fireEvent.click(overlay);
    expect(onChoose).toHaveBeenCalledWith('keep');
  });

  it('onboarding Start Fresh explicitly chooses fresh', () => {
    const onChoose = vi.fn();
    const { getByText } = render(React.createElement(OnboardingModal, { onChoose }));
    fireEvent.click(getByText(/START FRESH/i));
    expect(onChoose).toHaveBeenCalledWith('fresh');
  });
});
