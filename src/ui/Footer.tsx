// SPDX-License-Identifier: MIT
// Copyright 2026, Lukáš Czerner <lukas@czerner.cz>
// Information bar: app name, version, author, license and help (the texts are in the bundle).
import { useState } from 'preact/hooks';
import LICENSE from '../../LICENSE?raw';
import NOTICES from '../../THIRD-PARTY-NOTICES.md?raw';
import { HelpDialog } from './Help';
import { t } from './i18n';
import { Dialog } from './widgets';

const VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev';
const COMMIT = typeof __APP_COMMIT__ === 'string' ? __APP_COMMIT__ : 'dev';

/** `helpHref`: in the app, the help is a page. Without it (start screens), the help opens in a dialog. */
export function Footer({ helpHref }: { helpHref?: string }) {
  const [open, setOpen] = useState(false);
  const [help, setHelp] = useState(false);
  // The dialogs are outside the footer: inside, they would inherit the small font of the bar.
  return (
    <>
      <footer class="infobar footer">
        {/* The spaces between the parts keep the text readable (copy, screen readers). The bar draws its own separators. */}
        <span class="opt footer-opt">{t('appName')}</span>{' '}
        <span class="version">
          {VERSION} ({COMMIT})
        </span>{' '}
        <span class="opt footer-opt">{t('footer.author')}</span>{' '}
        <button type="button" class="btn-link" onClick={() => setOpen(true)}>
          {t('footer.license')}
        </button>
        {helpHref ? (
          <a href={helpHref}>{t('help.user')}</a>
        ) : (
          <button type="button" class="btn-link" onClick={() => setHelp(true)}>
            {t('help.user')}
          </button>
        )}
      </footer>
      {help && <HelpDialog onClose={() => setHelp(false)} />}
      {open && (
        <Dialog title={t('footer.licenseTitle')} onClose={() => setOpen(false)} wide>
          <pre class="raw license">{LICENSE}</pre>
          <h3>{t('footer.notices')}</h3>
          <pre class="raw license">{NOTICES}</pre>
          <div class="row end">
            <button type="button" class="btn btn-primary" autoFocus onClick={() => setOpen(false)}>
              {t('task.close')}
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}
