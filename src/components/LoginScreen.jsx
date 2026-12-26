import React, { useState } from 'react';
import { Lock, Sparkles, ArrowRight, ShieldCheck } from 'lucide-react';
import { api } from '../lib/api.js';

export default function LoginScreen({ initialized, remote, onSuccess }) {
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    if (!initialized && password !== confirm) {
      setError('Passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      if (!initialized) {
        await api.authSetup(username, password);
      } else {
        await api.authLogin(username, password);
      }
      onSuccess();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#171717] text-[#ececec] flex items-center justify-center p-4">
      <div className="w-full max-w-sm rounded-3xl bg-[#212121] border border-white/[0.08] p-8 shadow-2xl">
        <div className="flex flex-col items-center text-center mb-7">
          <div className="w-12 h-12 rounded-2xl bg-white text-[#171717] flex items-center justify-center mb-4 shadow-md">
            <Sparkles className="w-6 h-6" />
          </div>
          <h1 className="text-xl font-semibold tracking-tight text-white">Distragent</h1>
          <p className="text-sm text-[#9b9b9b] mt-1">
            {!initialized
              ? 'Create your admin password for remote HTTPS access'
              : (remote ? 'Remote access requires authentication' : 'Sign in to your local 3-GPU syndicate')}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-[#b4b4b4] mb-1.5">Username</label>
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="w-full rounded-xl bg-[#2f2f2f] border border-white/[0.08] px-3.5 py-2.5 text-sm text-white placeholder-[#7a7a7a] focus:outline-none focus:border-white/25"
              placeholder="admin"
              required
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#b4b4b4] mb-1.5">Password</label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full rounded-xl bg-[#2f2f2f] border border-white/[0.08] px-3.5 py-2.5 text-sm text-white placeholder-[#7a7a7a] focus:outline-none focus:border-white/25"
              placeholder="Minimum 6 characters"
              required
            />
          </div>
          {!initialized && (
            <div>
              <label className="block text-xs font-medium text-[#b4b4b4] mb-1.5">Confirm Password</label>
              <input
                type="password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                className="w-full rounded-xl bg-[#2f2f2f] border border-white/[0.08] px-3.5 py-2.5 text-sm text-white placeholder-[#7a7a7a] focus:outline-none focus:border-white/25"
                placeholder="Re-enter password"
                required
              />
            </div>
          )}

          {error && (
            <div className="rounded-xl bg-red-500/10 border border-red-500/25 px-3 py-2 text-xs text-red-300">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-full bg-white text-[#171717] hover:bg-neutral-200 font-semibold text-sm py-2.5 px-4 flex items-center justify-center gap-2 transition disabled:opacity-50 cursor-pointer"
          >
            {!initialized ? <ShieldCheck className="w-4 h-4" /> : <Lock className="w-4 h-4" />}
            <span>{busy ? 'Please wait…' : (!initialized ? 'Set Password & Enter' : 'Sign In')}</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </form>
      </div>
    </div>
  );
}
