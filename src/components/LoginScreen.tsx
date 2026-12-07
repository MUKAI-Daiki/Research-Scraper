import { Loader2 } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useState } from 'react';

export default function LoginScreen() {
  const { signInWithGoogle, authError } = useAuth();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleLogin = async () => {
    setLoading(true);
    setError('');
    try {
      await signInWithGoogle();
    } catch (e) {
      console.error('Google sign-in failed:', e);
      setError('サインインに失敗しました。しばらくしてからもう一度お試しください。');
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center px-4">
      <div className="card p-8 max-w-sm w-full text-center space-y-5">
        <div className="space-y-2">
          <div className="inline-flex items-center justify-center w-12 h-12 rounded-xl bg-accent-600/20 mb-1">
            <svg viewBox="0 0 24 24" className="w-6 h-6 text-accent-400" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
              <circle cx="11" cy="11" r="8" />
              <path d="m21 21-4.3-4.3" />
              <path d="M11 8v6" />
              <path d="M8 11h6" />
            </svg>
          </div>
          <h1 className="text-xl font-bold text-white">Research Scraper &<br />Coding Studio</h1>
          <p className="text-xs text-slate-400 leading-relaxed">
            Webデータの収集・質的コーディング・分析を<br />ブラウザ上で一気通貫で行える研究支援ツール
          </p>
        </div>

        <button
          onClick={handleLogin}
          disabled={loading}
          className="w-full inline-flex items-center justify-center gap-2.5 rounded-lg
                     border border-slate-600 bg-brand-800 px-4 py-2.5
                     text-sm font-medium text-white transition-all duration-200
                     hover:bg-brand-700 hover:border-slate-500
                     disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {loading ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <svg className="h-4 w-4" viewBox="0 0 24 24">
              <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" />
              <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
              <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
              <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
            </svg>
          )}
          Googleアカウントでサインイン
        </button>

        <p className="text-[11px] text-slate-400">
          @nua.ac.jp のGoogleアカウントでのみ利用できます
        </p>

        {(error || authError) && <p className="text-xs text-red-400">{error || authError}</p>}

        <p className="text-[11px] text-slate-500">
          サインインすることで、
          <a href="#/terms" className="text-accent-400/80 hover:text-accent-300 underline underline-offset-2">利用規約</a>
          および
          <a href="#/privacy" className="text-accent-400/80 hover:text-accent-300 underline underline-offset-2">プライバシーポリシー</a>
          に同意したものとみなされます。
        </p>
      </div>
    </div>
  );
}
