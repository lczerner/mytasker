// SPDX-License-Identifier: MIT
// Copyright 2026, Lukáš Czerner <lukas@czerner.cz>
// Error boundary: an error in the render of a part of the UI shows a message in that part.
// The rest of the app stays usable. Example: 1 op with bad data must not blank the whole app.
import { Component, type ComponentChildren } from 'preact';
import { t } from './i18n';

interface Props {
  children: ComponentChildren;
  /** 'drawer': the message is in a task panel, with a close button. */
  kind?: 'app' | 'page' | 'drawer';
  /** For kind 'drawer': closes the task panel. */
  onClose?: () => void;
  /** A new value removes the message and renders the children again (for example a new page). */
  resetKey?: string;
}

export class ErrorBoundary extends Component<Props, { error: unknown }> {
  override state = { error: null as unknown };

  static override getDerivedStateFromError(error: unknown) {
    return { error: error ?? new Error('unknown error') };
  }

  override componentDidCatch(error: unknown) {
    console.error('UI error:', error);
  }

  override componentDidUpdate(prev: Props) {
    if (prev.resetKey !== this.props.resetKey && this.state.error !== null) this.setState({ error: null });
  }

  override render() {
    const { kind = 'page', onClose, children } = this.props;
    if (this.state.error === null) return children;
    const box = (
      <div class="notice notice-danger warn crash" role="alert">
        <p>{t('msg.crash')}</p>
        <p class="row wrap">
          <button class="btn" type="button" onClick={() => location.reload()}>
            {t('msg.crashReload')}
          </button>
          {onClose && (
            <button class="btn" type="button" onClick={onClose}>
              {t('task.close')}
            </button>
          )}
        </p>
      </div>
    );
    if (kind === 'drawer') return <aside class="drawer">{box}</aside>;
    if (kind === 'app')
      return (
        <main class="gate">
          <div class="gate-box">
            <div class="gate-body">{box}</div>
          </div>
        </main>
      );
    return box;
  }
}
