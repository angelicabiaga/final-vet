import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Loader2, MailCheck, ShieldX } from 'lucide-react';

import { LoginLayout } from './Login';
import {
  cancelLoginApproval,
  checkLoginApproval,
  getPendingLoginApproval,
  resendLoginApproval,
  resolveLoginDestination,
  TRUSTED_DEVICE_DAYS,
} from '../../services/authService';

const POLL_MS = 3000;

// Shown on a device that isn't trusted, after a correct password. PawCruz
// emailed the account owner an "Is this you?" link; this page waits until
// they tap "Yes, it's me" in that email, then logs in.
export default function LoginApproval() {
  const navigate = useNavigate();
  const location = useLocation();
  const [pending, setPending] = useState(() => getPendingLoginApproval());
  const [state, setState] = useState(pending ? 'waiting' : 'missing'); // waiting | denied | expired | missing
  const [message, setMessage] = useState('');
  const [resent, setResent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [trustDevice, setTrustDevice] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(() => (pending ? Math.max(0, Math.round((pending.expiresAt - Date.now()) / 1000)) : 0));
  const trustRef = useRef(trustDevice);
  const doneRef = useRef(false);
  trustRef.current = trustDevice;

  // Ask every few seconds whether the email link was approved.
  useEffect(() => {
    if (state !== 'waiting') return undefined;
    let stopped = false;
    let timer = null;
    const poll = async () => {
      if (stopped || doneRef.current) return;
      try {
        const result = await checkLoginApproval(trustRef.current);
        if (stopped) return;
        if (result.status === 'approved') {
          doneRef.current = true;
          const destination = await resolveLoginDestination(result.session.profile, location.state?.from);
          navigate(destination.pathname, { replace: true, state: destination.state });
          return;
        }
        if (result.status === 'denied') { setState('denied'); return; }
        if (result.status !== 'pending') { setState('expired'); return; }
        setMessage('');
      } catch (error) {
        setMessage(error.message || 'Unable to check the approval. Retrying…');
      }
      timer = window.setTimeout(poll, POLL_MS);
    };
    timer = window.setTimeout(poll, POLL_MS);
    return () => { stopped = true; window.clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, pending?.requestId]);

  // Countdown until the link expires.
  useEffect(() => {
    if (state !== 'waiting' || !pending) return undefined;
    const tick = () => setSecondsLeft(Math.max(0, Math.round((pending.expiresAt - Date.now()) / 1000)));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [state, pending]);

  async function resend() {
    setBusy(true);
    setMessage('');
    setResent(false);
    try {
      const next = await resendLoginApproval();
      setPending(next);
      setState('waiting');
      setResent(true);
    } catch (error) {
      setMessage(error.message || 'Unable to send the email.');
    } finally {
      setBusy(false);
    }
  }

  function backToLogin() {
    cancelLoginApproval();
    navigate('/login', { replace: true });
  }

  if (state === 'missing') {
    return (
      <LoginLayout title='Approve login' subtitle='No login request was found.' showBackToHome>
        <div className='otp-blocked-card la-note'>Please log in again.</div>
        <div className='links'><Link to='/login'>Back to login</Link></div>
      </LoginLayout>
    );
  }

  const minutes = Math.floor(secondsLeft / 60);
  const seconds = String(secondsLeft % 60).padStart(2, '0');

  return (
    <LoginLayout
      title={state === 'denied' ? 'Login denied' : state === 'expired' ? 'Link expired' : 'Check your email'}
      subtitle={
        state === 'waiting'
          ? `We sent a login approval link to ${pending.maskedEmail || 'your email'}.`
          : state === 'denied'
            ? 'This login was denied from the approval email.'
            : 'The approval link was not used in time.'
      }
      showBackToHome
    >
      <style>{`
        .la-wrap{display:grid;gap:14px}
        .la-status{display:flex;align-items:center;justify-content:center;gap:10px;padding:14px;border-radius:14px;background:#e7f6fc;color:#1f6d93;font-weight:700;font-size:14px}
        .la-status.bad{background:#fdecec;color:#a8342d}
        .la-spin{animation:la-spin 1s linear infinite}
        @keyframes la-spin{to{transform:rotate(360deg)}}
        .la-steps{margin:0;padding:12px 14px 12px 32px;border:1px solid #d6e9f2;border-radius:12px;background:#fff;color:#3d5c6c;font-size:13.5px;line-height:1.7}
        .la-note{padding:12px 14px;border-radius:12px;background:#fdecec;color:#a8342d;font-weight:600;font-size:13.5px}
        .la-ok{margin:0;color:#1f8550;font-size:13px;font-weight:700;text-align:center}
        .la-msg{margin:0;color:#a8342d;font-size:13px;font-weight:600;text-align:center}
        .login-screen-card label.la-trust{display:grid!important;grid-template-columns:17px 1fr!important;column-gap:10px!important;align-items:flex-start!important;margin:0!important;text-transform:none!important;font-weight:400!important;letter-spacing:normal!important;cursor:pointer}
        .la-trust input{width:17px;height:17px;margin:1px 0 0!important;accent-color:#4da8da}
        .la-trust strong{font-size:13px;font-weight:600;color:#3d5c6c}
        .la-trust small{display:block;font-size:11px;color:#7c94a1;font-weight:500}
        .la-secondary{color:#267fa9!important;background:#e7f6fc!important;border:1px solid #c5e8f5!important;box-shadow:none!important}
        .la-expiry{color:#6b8796;font-weight:700;white-space:nowrap}
      `}</style>

      <div className='la-wrap'>
        {state === 'waiting' ? (
          <div className='la-status'>
            <Loader2 size={18} className='la-spin' /> Waiting for your approval…
          </div>
        ) : (
          <div className='la-status bad'>
            <ShieldX size={18} /> {state === 'denied' ? 'Login denied' : 'Link expired'}
          </div>
        )}

        {state === 'waiting' && (
          <ol className='la-steps'>
            <li>Open the email <strong>"PawCruz: Is this you trying to log in?"</strong></li>
            <li>Click <strong>Review this login</strong>, then <strong>Yes, it's me</strong>.</li>
            <li>This page will log you in automatically.</li>
          </ol>
        )}

        {state === 'waiting' && (
          <label className='la-trust'>
            <input type='checkbox' checked={trustDevice} onChange={(event) => setTrustDevice(event.target.checked)} />
            <span>
              <strong>Trust this device for {TRUSTED_DEVICE_DAYS} days</strong>
              <small>After approval, do not ask again on this device for {TRUSTED_DEVICE_DAYS} days.</small>
            </span>
          </label>
        )}

        {state === 'denied' && (
          <div className='la-note'>If this wasn't you, change your password right away.</div>
        )}

        {resent && state === 'waiting' && <p className='la-ok'><MailCheck size={14} style={{ verticalAlign: '-2px' }} /> A new email was sent. Use the newest one.</p>}
        {message && <p className='la-msg'>{message}</p>}

        {state !== 'denied' && (
          <button type='button' className='la-secondary' disabled={busy} onClick={resend}>
            {busy ? 'Sending…' : 'Resend email'}
          </button>
        )}

        <div className='links'>
          <button type='button' onClick={backToLogin} style={{ all: 'unset', cursor: 'pointer', color: '#267fa9', fontWeight: 700 }}>
            Back to login
          </button>
          {state === 'waiting' && <span className='la-expiry'>Expires in {minutes}:{seconds}</span>}
        </div>
      </div>
    </LoginLayout>
  );
}
