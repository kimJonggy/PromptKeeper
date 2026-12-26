import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { useDialogA11y } from '../src/hooks/useDialogA11y.js';
import ErrorBoundary from '../src/components/common/ErrorBoundary.jsx';
import PromptCard from '../src/components/PromptCard.jsx';
import * as AppContextModule from '../src/context/AppContext.jsx';

function TestDialog({ onClose }) {
  const ref = useDialogA11y(onClose, 'Test dialog');
  return (
    <div className="modal-overlay">
      <div ref={ref}>
        <button>First</button>
        <button>Second</button>
      </div>
    </div>
  );
}

describe('Final audit — UI accessibility and safety', () => {
  it('adds dialog semantics, moves focus, traps Tab, and closes on Escape', () => {
    const onClose = vi.fn();
    render(<TestDialog onClose={onClose} />);

    const dialog = screen.getByRole('dialog', { name: 'Test dialog' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(document.activeElement.textContent).toBe('First');

    const second = screen.getByText('Second');
    second.focus();
    fireEvent.keyDown(second, { key: 'Tab' });
    expect(document.activeElement.textContent).toBe('First');

    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('PromptCard is keyboard operable with Enter', () => {
    const setActiveId = vi.fn();
    vi.spyOn(AppContextModule, 'useApp').mockReturnValue({
      activeId: null,
      setActiveId,
      toggleFav: vi.fn(),
      copyPrompt: vi.fn(),
      modelColors: {},
      viewMode: 'grid',
      togglePinPrompt: vi.fn(),
      bulkSelectedIds: [],
      setBulkSelectedIds: vi.fn(),
      logRecentItem: vi.fn(),
      openRunner: vi.fn(),
      openOptimizer: vi.fn(),
      updatePrompt: vi.fn()
    });

    const prompt = { id: 'p1', title: 'Keyboard Prompt', body: 'Body', tags: [], uses: 0 };
    const { container } = render(<PromptCard p={prompt} />);
    const card = container.querySelector('[role="button"]');
    expect(card).toBeTruthy();
    fireEvent.keyDown(card, { key: 'Enter' });
    expect(setActiveId).toHaveBeenCalledWith('p1');
  });

  it('ErrorBoundary hides raw internal error message from users', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const Thrower = () => { throw new Error('secret internal detail'); };
    render(
      <ErrorBoundary>
        <Thrower />
      </ErrorBoundary>
    );
    expect(screen.queryByText(/secret internal detail/i)).not.toBeInTheDocument();
    expect(screen.getByText(/error occurred/i)).toBeInTheDocument();
    spy.mockRestore();
  });
});
