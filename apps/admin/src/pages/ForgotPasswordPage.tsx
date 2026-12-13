import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ArrowLeft } from '../components/icons';
import { api } from '../lib/api';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { useT } from '../i18n';

/**
 * «Забули пароль?»: asks for the email and always answers the same, whether or not it has an account. The email's link
 * opens `/set-password`, the page our password links use.
 */
export default function ForgotPasswordPage() {
  const { t } = useT();
  const location = useLocation();
  const [email, setEmail] = useState(
    () => (location.state as { email?: string } | null)?.email ?? '',
  );
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await api.post('/auth/password-reset', { email: email.trim() });
      setSent(true);
    } catch {
      setError(t('set_password.forgot_error'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50">
      <div className="w-full max-w-sm">
        <Link
          to="/login"
          state={{ email }}
          className="inline-flex items-center gap-1.5 text-sm text-gray-400 hover:text-gray-600 transition-colors mb-6"
        >
          <ArrowLeft className="h-4 w-4" />
          {t('set_password.forgot_back')}
        </Link>
        <div className="flex flex-col items-center mb-8">
          <img
            src="/logo-square.png"
            alt="DirectMate"
            className="h-12 w-12 rounded-2xl object-cover mb-4"
          />
          <h1 className="text-xl font-semibold text-gray-900">DirectMate</h1>
        </div>

        <div className="bg-white rounded-2xl border border-gray-200 shadow-sm p-6">
          {sent ? (
            <div className="space-y-2">
              <h2 className="text-base font-semibold text-gray-900">
                {t('set_password.forgot_sent_title')}
              </h2>
              <p className="text-sm text-gray-600 break-words">
                {t('set_password.forgot_sent_text', { email: email.trim() })}
              </p>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <h2 className="text-base font-semibold text-gray-900">
                  {t('set_password.forgot_title')}
                </h2>
                <p className="text-sm text-gray-600 mt-1">
                  {t('set_password.forgot_text')}
                </p>
              </div>
              <Input
                label={t('auth.email')}
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                autoComplete="email"
                autoFocus
                required
              />
              {error && (
                <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2">
                  <p className="text-sm text-red-600">{error}</p>
                </div>
              )}
              <Button
                type="submit"
                loading={loading}
                className="w-full"
                size="lg"
              >
                {t('set_password.forgot_send')}
              </Button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
