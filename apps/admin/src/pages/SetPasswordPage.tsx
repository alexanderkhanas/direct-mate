import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { useT } from '../i18n';

const MIN_LENGTH = 8;

type State =
  | { kind: 'checking' }
  | { kind: 'invalid' }
  | { kind: 'form'; token: string; email: string }
  | { kind: 'saved'; email: string };

/** The token comes after `#` (`/set-password#t=…`): it never reaches a server log. */
function tokenFromHash(): string | null {
  return new URLSearchParams(window.location.hash.slice(1)).get('t');
}

const linkInvalid = (err: unknown) =>
  (err as { response?: { data?: { error?: { details?: { code?: string } } } } })
    ?.response?.data?.error?.details?.code === 'link_invalid';

/**
 * A password link's page (`npm run password-link`): public, outside the admin. Shows whose password it sets, takes a new
 * one twice, and sends the owner to sign in. Two-factor setup, where the store requires it, happens at that sign-in.
 */
export default function SetPasswordPage() {
  const navigate = useNavigate();
  const { t } = useT();
  const [state, setState] = useState<State>({ kind: 'checking' });
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const token = tokenFromHash();
    // Out of the address bar and the history once read.
    if (window.location.hash)
      window.history.replaceState(null, '', window.location.pathname);
    if (!token) {
      setState({ kind: 'invalid' });
      return;
    }
    api
      .post<{ email: string }>('/auth/password-link/check', { token })
      .then(({ data }) => setState({ kind: 'form', token, email: data.email }))
      .catch(() => setState({ kind: 'invalid' }));
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (state.kind !== 'form') return;
    if (password.length < MIN_LENGTH)
      return setError(t('set_password.too_short'));
    if (password !== repeat) return setError(t('set_password.mismatch'));
    setError('');
    setSaving(true);
    try {
      const { data } = await api.post<{ email: string }>(
        '/auth/password-link',
        { token: state.token, password },
      );
      setState({ kind: 'saved', email: data.email });
    } catch (err) {
      if (linkInvalid(err)) setState({ kind: 'invalid' });
      else setError(t('set_password.error'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50">
      <div className="w-full max-w-sm">
        <div className="flex flex-col items-center mb-8">
          <img
            src="/logo-square.png"
            alt="DirectMate"
            className="h-12 w-12 rounded-2xl object-cover mb-4"
          />
          <h1 className="text-xl font-semibold text-gray-900">DirectMate</h1>
        </div>

        <div className="bg-white rounded-2xl border border-gray-200 shadow-sm p-6">
          {state.kind === 'checking' && (
            <p className="text-sm text-gray-500 text-center">
              {t('set_password.checking')}
            </p>
          )}

          {state.kind === 'invalid' && (
            <div className="space-y-2">
              <h2 className="text-base font-semibold text-gray-900">
                {t('set_password.invalid_title')}
              </h2>
              <p className="text-sm text-gray-600">
                {t('set_password.invalid_text')}
              </p>
            </div>
          )}

          {state.kind === 'form' && (
            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <h2 className="text-base font-semibold text-gray-900">
                  {t('set_password.title')}
                </h2>
                <p className="text-sm text-gray-600 mt-1 break-all">
                  {t('set_password.for_account', { email: state.email })}
                </p>
              </div>
              {/* For password managers: the account the new password belongs to. */}
              <input
                type="email"
                value={state.email}
                autoComplete="username"
                readOnly
                hidden
              />
              <Input
                label={t('set_password.password')}
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="new-password"
                autoFocus
                required
              />
              <Input
                label={t('set_password.repeat')}
                type="password"
                value={repeat}
                onChange={(e) => setRepeat(e.target.value)}
                autoComplete="new-password"
                required
              />
              <p className="text-xs text-gray-500">{t('set_password.hint')}</p>
              {error && (
                <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2">
                  <p className="text-sm text-red-600">{error}</p>
                </div>
              )}
              <Button
                type="submit"
                loading={saving}
                className="w-full"
                size="lg"
              >
                {t('set_password.save')}
              </Button>
            </form>
          )}

          {state.kind === 'saved' && (
            <div className="space-y-4">
              <div className="space-y-2">
                <h2 className="text-base font-semibold text-gray-900">
                  {t('set_password.saved_title')}
                </h2>
                <p className="text-sm text-gray-600">
                  {t('set_password.saved_text')}
                </p>
              </div>
              <Button
                className="w-full"
                size="lg"
                onClick={() =>
                  navigate('/login', { state: { email: state.email } })
                }
              >
                {t('set_password.to_login')}
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
