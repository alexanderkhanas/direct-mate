import { useSearchParams } from 'react-router-dom';
import { cn } from '../lib/cn';
import { useT } from '../i18n';
import { BackgroundList } from '../components/direct-history/BackgroundList';
import { DirectDraftCard } from '../components/direct-history/DirectDraftCard';
import { useHistoryImport } from '../components/onboarding/historyImport';

type Tab = 'conversations' | 'draft';

/**
 * «Історія Direct» (agency stores, stage 5a): what the read of the agency's Direct before its AI agent joined kept. Two
 * tabs: «Розмови», a summary per conversation to work through (who to never answer, who is waiting, what was quoted),
 * and «Чернетка налаштувань», the settings drafted from the same read, to copy into Settings. The tab is in the URL
 * (`?tab=draft`) with the list's own filters.
 */
export default function DirectHistoryPage() {
  const { t } = useT();
  const [params, setParams] = useSearchParams();
  const tab: Tab = params.get('tab') === 'draft' ? 'draft' : 'conversations';
  const { data: history } = useHistoryImport({ poll: true });
  const hasDraft = !!history?.import?.agency;

  const tabs: Array<{ key: Tab; label: string }> = [
    { key: 'conversations', label: t('agency.direct_history.tab_conversations') },
    { key: 'draft', label: t('agency.direct_history.tab_draft') },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-gray-900">{t('agency.direct_history.title')}</h1>
        <p className="mt-1 text-sm text-gray-500">{t('agency.direct_history.subtitle')}</p>
      </div>

      <div role="tablist" aria-label={t('agency.direct_history.title')} className="flex w-fit gap-1 rounded-lg bg-gray-100 p-1">
        {tabs.map((option) => (
          <button
            key={option.key}
            type="button"
            role="tab"
            aria-selected={tab === option.key}
            // Each tab keeps its own URL: the list's filters don't follow into the draft.
            onClick={() => setParams(option.key === 'draft' ? { tab: 'draft' } : {}, { replace: true })}
            className={cn(
              'rounded-md px-3 py-1.5 text-sm font-medium transition-colors',
              tab === option.key ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700',
            )}
          >
            {option.label}
          </button>
        ))}
      </div>

      {tab === 'conversations' ? (
        <BackgroundList />
      ) : hasDraft ? (
        <DirectDraftCard />
      ) : (
        <p className="text-sm text-gray-500">{t('agency.direct_history.no_draft')}</p>
      )}
    </div>
  );
}
