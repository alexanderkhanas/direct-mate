import { AlertCircle } from '../icons';
import { useT } from '../../i18n';
import { Button } from './Button';

/** In place of a page whose data didn't load: says so and tries again. */
export function LoadError({ onRetry }: { onRetry: () => void }) {
  const { t } = useT();
  return (
    <div role="alert" className="flex flex-col items-center justify-center py-16 text-center">
      <AlertCircle className="h-10 w-10 text-gray-300 mb-3" aria-hidden="true" />
      <p className="text-sm font-medium text-gray-600">{t('common.load_failed')}</p>
      <Button variant="secondary" size="sm" className="mt-4" onClick={onRetry}>
        {t('common.retry')}
      </Button>
    </div>
  );
}
