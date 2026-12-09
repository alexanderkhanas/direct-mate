import type { ReactNode } from 'react';
import { AlertCircle, AlertTriangle, MessageSquare, RotateCcw } from '../../icons';
import { cn } from '../../../lib/cn';
import { useMediaQuery } from '../../../lib/useMediaQuery';
import { useT } from '../../../i18n';
import { Button } from '../../ui/Button';
import { IconButton, Sheet } from '../../setup/ui';
import { TestChat, useResetTestChat, useTestChatWaiting } from '../../onboarding/TestChat';
import { useAgencyDraft } from './AgencyDraftProvider';

/*
 * What the agency Settings page shows once, whichever section is open: the button and sheet of the test chat, the
 * banners about the stored config, and the bar that saves the agency settings.
 */

/** «Спробувати AI-агента»: opens the test chat. */
export function TryAgentButton() {
  const { t } = useT();
  const { setChatOpen } = useAgencyDraft();
  return (
    <Button variant="secondary" size="sm" onClick={() => setChatOpen(true)}>
      <MessageSquare className="h-3.5 w-3.5" />
      {t('agency.try_agent')}
    </Button>
  );
}

/** No agency config yet, or a stored one that doesn't parse: either way the agent is silent. */
export function AgencyBanners() {
  const { t } = useT();
  const { missing, brokenStored } = useAgencyDraft();
  if (missing) {
    return (
      <Banner tone="amber" title={t('agency.missing_title')}>
        {t('agency.missing_text')}
      </Banner>
    );
  }
  if (brokenStored) {
    return (
      <Banner tone="red" title={t('agency.invalid_title')}>
        {t('agency.invalid_text')}
      </Banner>
    );
  }
  return null;
}

function Banner({ tone, title, children }: { tone: 'amber' | 'red'; title: string; children: ReactNode }) {
  const Icon = tone === 'red' ? AlertCircle : AlertTriangle;
  return (
    <div
      className={cn(
        'flex items-start gap-3 rounded-xl border px-4 py-3',
        tone === 'red' ? 'border-red-200 bg-red-50 text-red-800' : 'border-amber-200 bg-amber-50 text-amber-800',
      )}
    >
      <Icon className="mt-0.5 h-4 w-4 flex-none" />
      <div>
        <p className="text-sm font-medium">{title}</p>
        <p className="text-sm mt-0.5">{children}</p>
      </div>
    </div>
  );
}

/**
 * The bar that saves the agency settings, at the bottom of whichever section is open while there are unsaved changes
 * or suggestions from the Direct in the form, just after a save, or after a failed one. `changed`: the titles of the
 * sections with unsaved changes.
 */
export function AgencySaveBar({ changed }: { changed: string[] }) {
  const { t } = useT();
  const { dirty: edited, justSaved, failed, saving, errorCount, orphans, save, cancel, reveal, setChatOpen, direct } = useAgencyDraft();
  const suggested = Object.entries(direct.inForm).filter(([, n]) => (n ?? 0) > 0);
  const suggestedCount = suggested.reduce((sum, [, n]) => sum + (n ?? 0), 0);
  const dirty = edited || suggestedCount > 0;
  if (!dirty && !justSaved && !failed) return null;
  return (
    <div className="sticky bottom-0 z-10 rounded-xl border border-gray-200 bg-white px-4 py-3 shadow-lg" role="status">
      <div className="flex flex-wrap items-center gap-2">
        <span className={cn('flex-1 text-sm', errorCount > 0 && dirty ? 'text-red-600' : 'text-gray-700')}>
          {!dirty && justSaved
            ? t('agency.saved')
            : errorCount > 0
              ? t('agency.has_errors', { n: errorCount })
              : !edited
                ? t('agency.suggest_bar', {
                    n: suggestedCount,
                    sections: suggested.map(([id]) => t(`agency.sections.${id}.title`)).join(', '),
                  })
                : changed.length > 0
                  ? t('agency.unsaved_in', { sections: changed.join(', ') })
                  : t('agency.unsaved')}
        </span>
        {dirty && errorCount > 0 && (
          <Button variant="ghost" size="sm" onClick={reveal}>
            {t('agency.show_first')}
          </Button>
        )}
        {!dirty && justSaved && (
          <Button variant="secondary" size="sm" onClick={() => setChatOpen(true)}>
            <MessageSquare className="h-3.5 w-3.5" />
            {t('agency.saved_try')}
          </Button>
        )}
        {dirty && (
          <>
            {edited && (
              <Button variant="ghost" size="sm" onClick={cancel} disabled={saving}>
                {t('agency.cancel')}
              </Button>
            )}
            <Button size="sm" onClick={save} loading={saving}>
              {t('agency.save')}
            </Button>
          </>
        )}
      </div>
      {orphans.length > 0 && (
        <div className="mt-2 text-xs text-red-600">
          <p className="font-medium">{t('agency.other_errors')}</p>
          <ul className="mt-0.5 space-y-0.5">
            {orphans.map(([path, text]) => (
              <li key={path}>
                {path || 'flow_config.agency'}: {text}
              </li>
            ))}
          </ul>
        </div>
      )}
      {failed && <p className="mt-2 text-xs text-red-600">{t('agency.save_failed')}</p>}
    </div>
  );
}

/** The test chat, in a sheet from the right (from the bottom on a phone). */
export function AgencyTestChat() {
  const { t } = useT();
  const { chatOpen, setChatOpen } = useAgencyDraft();
  const desktop = useMediaQuery('(min-width: 1024px)');
  return (
    <Sheet
      open={chatOpen}
      onClose={() => setChatOpen(false)}
      title={t('agency.test_chat_title')}
      side={desktop ? 'right' : 'bottom'}
      tall
      header={<ChatHeader />}
    >
      <TestChat agency hideHeader className="flex-1 border-t border-dm-line" />
    </Sheet>
  );
}

/** The test chat sheet's header: what it is, and «Почати заново». */
function ChatHeader() {
  const { t } = useT();
  const reset = useResetTestChat();
  const waiting = useTestChatWaiting();
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2.5">
      <div className="flex min-w-0 flex-1 flex-col">
        <h2 className="text-[15px] font-semibold leading-tight text-dm-ink">{t('agency.test_chat_title')}</h2>
        <span className="truncate text-xs leading-snug text-dm-muted">{t('agency.test_chat_sub')}</span>
      </div>
      <IconButton label={t('setup_bot.reset')} onClick={() => reset.mutate()} disabled={reset.isPending || waiting}>
        <RotateCcw className="h-5 w-5" />
      </IconButton>
    </div>
  );
}
