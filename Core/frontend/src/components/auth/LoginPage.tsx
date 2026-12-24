import React, { useState } from 'react';
import { useApp } from '../../context/AppContext';
import { Radio, ArrowRight, Lock, User, AlertCircle, Eye, EyeOff } from 'lucide-react';

export const LoginPage: React.FC = () => {
  const { login, bootstrapAdmin, bootstrapRequired, settings } = useApp();
  const brandName = settings.workspaceName?.trim() || 'MPVUT';
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [secondPassword, setSecondPassword] = useState('');
  const [showSecondPassword, setShowSecondPassword] = useState(false);
  const [secondPasswordRequired, setSecondPasswordRequired] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault(); setError(null); setBusy(true);
    if (bootstrapRequired) {
      const failure = await bootstrapAdmin(name.trim(), username.trim(), phone.trim(), email.trim(), password);
      setBusy(false);
      if (failure) setError(failure);
      return;
    }
    const result = await login(username.trim(), password, secondPasswordRequired ? secondPassword : undefined);
    setBusy(false);
    if (result.secondPasswordRequired) {
      setSecondPasswordRequired(true);
      return;
    }
    if (result.error) setError(result.error);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 text-white">
      <div className="w-full max-w-md">
        <div className="text-center mb-8">
          <div className="inline-flex items-center gap-3 px-5 py-3 rounded-2xl bg-white/5 border border-white/10 mb-4">
            <div className="w-9 h-9 rounded-xl bg-indigo-600 flex items-center justify-center"><Radio className="w-5 h-5" /></div>
            <div className="text-left"><div className="text-lg font-extrabold tracking-tight">{brandName}</div><div className="text-[10px] text-indigo-400 font-semibold tracking-wider uppercase">Workspace</div></div>
          </div>
          <p className="text-slate-400 text-xs">{bootstrapRequired ? 'Create the first workspace owner account.' : 'Sign in to access your workspace.'}</p>
        </div>
        <div className="p-8 rounded-2xl bg-white/[0.04] border border-white/10 shadow-2xl">
          <form onSubmit={handleSubmit} className="space-y-5 text-xs">
            {bootstrapRequired ? (
              <>
                <div>
                  <label htmlFor="login-username" className="block text-[11px] font-semibold text-slate-300 uppercase mb-1.5">Username <span className="text-rose-300">*</span></label>
                  <div className="relative"><User className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" /><input id="login-username" required autoComplete="username" value={username} onChange={e => setUsername(e.target.value)} className="w-full pl-10 pr-3.5 py-2.5 rounded-xl bg-white/[0.07] border border-white/10 text-white" placeholder="Choose a username" /></div>
                </div>
                <div>
                  <label htmlFor="login-phone" className="block text-[11px] font-semibold text-slate-300 uppercase mb-1.5">Phone number <span className="text-rose-300">*</span></label>
                  <input id="login-phone" type="tel" required autoComplete="tel" value={phone} onChange={e => setPhone(e.target.value)} className="w-full px-3.5 py-2.5 rounded-xl bg-white/[0.07] border border-white/10 text-white" placeholder="Phone number" />
                </div>
                <div>
                  <label htmlFor="login-name" className="block text-[11px] font-semibold text-slate-300 uppercase mb-1.5">Full name <span className="text-slate-500 normal-case">(optional)</span></label>
                  <input id="login-name" autoComplete="name" value={name} onChange={e => setName(e.target.value)} className="w-full px-3.5 py-2.5 rounded-xl bg-white/[0.07] border border-white/10 text-white" placeholder="Your name" />
                </div>
                <div>
                  <label htmlFor="login-email" className="block text-[11px] font-semibold text-slate-300 uppercase mb-1.5">Email <span className="text-slate-500 normal-case">(optional)</span></label>
                  <input id="login-email" type="email" autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} className="w-full px-3.5 py-2.5 rounded-xl bg-white/[0.07] border border-white/10 text-white" placeholder="name@example.com" />
                </div>
              </>
            ) : (
              <div>
                <label htmlFor="login-username" className="block text-[11px] font-semibold text-slate-300 uppercase mb-1.5">Username</label>
                <div className="relative">
                  <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    id="login-username"
                    type="text"
                    required
                    autoComplete="username"
                    value={username}
                    onChange={e => {
                      setUsername(e.target.value);
                      if (secondPasswordRequired) {
                        setSecondPasswordRequired(false);
                        setSecondPassword('');
                      }
                    }}
                    className="w-full pl-10 pr-3.5 py-2.5 rounded-xl bg-white/[0.07] border border-white/10 text-white"
                    placeholder="Enter username"
                  />
                </div>
              </div>
            )}
            <div>
              <label htmlFor="login-password" className="block text-[11px] font-semibold text-slate-300 uppercase mb-1.5">Password</label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  id="login-password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={bootstrapRequired ? 10 : undefined}
                  autoComplete={bootstrapRequired ? 'new-password' : 'current-password'}
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  className="w-full pl-10 pr-10 py-2.5 rounded-xl bg-white/[0.07] border border-white/10 text-white"
                  placeholder={bootstrapRequired ? 'At least 10 characters' : 'Password'}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(prev => !prev)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
            {!bootstrapRequired && secondPasswordRequired && (
              <div>
                <label htmlFor="login-second-password" className="block text-[11px] font-semibold text-indigo-300 uppercase mb-1.5">
                  Second Password <span className="text-slate-400 normal-case">(Super Admin)</span>
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-indigo-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    id="login-second-password"
                    type={showSecondPassword ? 'text' : 'password'}
                    required
                    autoFocus
                    autoComplete="current-password"
                    value={secondPassword}
                    onChange={e => setSecondPassword(e.target.value)}
                    className="w-full pl-10 pr-10 py-2.5 rounded-xl bg-white/[0.07] border border-indigo-400/40 text-white focus:outline-none focus:border-indigo-400"
                    placeholder="Enter second password"
                  />
                  <button
                    type="button"
                    onClick={() => setShowSecondPassword(prev => !prev)}
                    aria-label={showSecondPassword ? 'Hide second password' : 'Show second password'}
                    className="absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950"
                  >
                    {showSecondPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                <p className="mt-1.5 text-[11px] text-indigo-300/80">
                  Second password is enabled for this Super Admin account.
                </p>
              </div>
            )}
            {error && <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 flex gap-2"><AlertCircle className="w-4 h-4 shrink-0" /><span>{error}</span></div>}
            <button disabled={busy} type="submit" className="w-full py-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white font-semibold flex items-center justify-center gap-2">
              <span>{busy ? 'Please wait…' : bootstrapRequired ? 'Create Workspace Owner' : 'Sign In'}</span><ArrowRight className="w-3.5 h-3.5" />
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};
