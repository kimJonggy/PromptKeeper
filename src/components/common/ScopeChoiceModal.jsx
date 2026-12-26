import React from 'react';
import { useDialogA11y } from '../../hooks/useDialogA11y.js';

export default function ScopeChoiceModal({ email, onUpload, onUseCloud }) {
  const dialogRef = useDialogA11y(() => {}, 'Local library choice');
  return (
    <div className="modal-overlay" style={{ zIndex: 1400 }}>
      <div
        ref={dialogRef}
        className="industrial-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="scope-choice-title"
        style={{ maxWidth: 460, padding: 24 }}
      >
        <h2 id="scope-choice-title" style={{ fontSize: 16, marginBottom: 10 }}>
          Use this device&apos;s local library?
        </h2>
        <p style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 18, lineHeight: 1.5 }}>
          You are signed in{email ? ` as ${email}` : ''}. This device has local data stored outside any account.
          Upload it to this account, or start from the cloud library on this account.
        </p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <button className="btn btn-fw" onClick={onUpload} style={{ background: 'var(--accent)', color: '#000', fontWeight: 700 }}>
            Upload local library
          </button>
          <button className="btn btn-fw" onClick={onUseCloud} style={{ background: 'var(--bg-surface-hover)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}>
            Use cloud library only
          </button>
        </div>
      </div>
    </div>
  );
}
