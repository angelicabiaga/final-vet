import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CheckCircle2, Laptop, Loader2, MapPin, ShieldAlert, Smartphone, XCircle } from 'lucide-react';

import { LoginLayout } from './Login';
import { answerEmailLoginApproval, getEmailLoginApproval } from '../../services/authService';

function formatWhen(value) {
  if (!value) return '';
  return new Date(value).toLocaleString('en-PH', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

// Opened from the "Is this you trying to log in?" email. Asks the owner to
// confirm with a button (never approves just by opening the link, because
// some email apps open links on their own to scan them).
export default function ApproveLogin() {
  const [params] = useSearchParams();
  const requestId = params.get('r') || '';
  const token = params.get('t') || '';
  const [info, setInfo] = useState(null);
  const [state, setState] = useState('loading'); // loading | ask | approved | denied | expired | invalid | answered
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await getEmailLoginApproval(requestId, token);
        if (cancelled) return;
        setInfo(data);
        const status = data?.status;
        if (status === 'pending') setState('ask');
        else if (status === 'expired' || status === 'cancelled') setState('expired');
        else if (status === 'approved' || status === 'used') setState('answered');
        else if (status === 'denied') setState('denied');
        else setState('invalid');
      } catch {
        if (!cancelled) setState('invalid');
      }
    })();
    return () => { cancelled = true; };
  }, [requestId, token]);

  async function answer(approve) {
    setBusy(true);
    setMessage('');
    try {
      const data = await answerEmailLoginApproval(requestId, token, approve);
      if (data?.status === 'approved') setState('approved');
      else if (data?.status === 'denied') setState('denied');
      else if (data?.status === 'expired' || data?.status === 'cancelled') setState('expired');
      else setState('answered');
    } catch (error) {
      setMessage(error.message || 'Unable to send your answer. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  const deviceName = info?.deviceName || 'Unknown device';
  const isPhone = /iPhone|Android phone|iPad|tablet/i.test(deviceName);

  const titles = {
    loading: ['Login request', 'Loading…'],
    ask: ['Is this you?', 'Someone entered your PawCruz password on this device.'],
    approved: ['Login approved', 'The device is now logging in. You can close this page.'],
    denied: ['Login denied', 'The device was blocked from logging in.'],
    expired: ['Link expired', 'This login request is no longer active.'],
    answered: ['Already answered', 'This login request was already handled.'],
    invalid: ['Invalid link', 'This approval link is not valid.'],
  };
  const [title, subtitle] = titles[state];

  return (
    <LoginLayout title={title} subtitle={subtitle} showBackToHome>
      <style>{`
        .al-wrap{display:grid;gap:14px}
        .al-device{display:flex;align-items:center;gap:12px;padding:14px;border:1px solid #d6e9f2;border-radius:14px;background:#fff;text-align:left}
        .al-device-icon{width:42px;height:42px;border-radius:12px;display:grid;place-items:center;background:#e2f2fa;color:#2c7fb8;flex-shrink:0}
        .al-device strong{display:block;color:#1d3a4a;font-size:15px}
        .al-device small{display:inline-flex;align-items:center;gap:4px;color:#6f8793;font-size:12.5px;flex-wrap:wrap}
        .al-actions{display:grid;grid-template-columns:1fr 1fr;gap:10px}
        .al-deny{color:#b33d35!important;background:#fff!important;border:1px solid #f1cfcc!important;box-shadow:none!important}
        .al-hint{margin:0;color:#8aa0ab;font-size:12.5px;text-align:center}
        .al-msg{margin:0;color:#a8342d;font-size:13px;font-weight:600;text-align:center}
        .al-result{display:grid;justify-items:center;gap:8px;padding:6px 0}
        .al-result.ok{color:#1f8550}.al-result.bad{color:#b33d35}.al-result.info{color:#2c7fb8}
        .al-spin{animation:al-spin 1s linear infinite}
        @keyframes al-spin{to{transform:rotate(360deg)}}
      `}</style>

      <div className='al-wrap'>
        {state === 'loading' && <div className='al-result info'><Loader2 size={34} className='al-spin' /></div>}

        {state === 'ask' && (
          <>
            <div className='al-device'>
              <span className='al-device-icon'>{isPhone ? <Smartphone size={20} /> : <Laptop size={20} />}</span>
              <span>
                <strong>{deviceName}</strong>
                <small>
                  {info?.location ? <><MapPin size={12} /> {info.location} · </> : null}
                  {formatWhen(info?.createdAt)}
                </small>
              </span>
            </div>
            <div className='al-actions'>
              <button type='button' className='al-deny' disabled={busy} onClick={() => answer(false)}>No, deny</button>
              <button type='button' disabled={busy} onClick={() => answer(true)}>{busy ? 'Sending…' : "Yes, it's me"}</button>
            </div>
            {message && <p className='al-msg'>{message}</p>}
            <p className='al-hint'><ShieldAlert size={13} style={{ verticalAlign: '-2px' }} /> If this wasn't you, deny it and change your password.</p>
          </>
        )}

        {state === 'approved' && <div className='al-result ok'><CheckCircle2 size={44} /></div>}
        {state === 'denied' && (
          <>
            <div className='al-result bad'><XCircle size={44} /></div>
            <p className='al-hint'>If this wasn't you, log in and change your password right away.</p>
          </>
        )}
        {['expired', 'answered', 'invalid'].includes(state) && <div className='al-result info'><ShieldAlert size={40} /></div>}

        {state !== 'ask' && state !== 'loading' && (
          <div className='links'><Link to='/login'>Go to login</Link></div>
        )}
      </div>
    </LoginLayout>
  );
}
