import React, { useEffect, useRef, useState } from 'react';
import { TRANSLATIONS } from '../js/data.js';
import {
  offlineSupported, cachedChapterCount, downloadTranslation, removeTranslation, requestPersistentStorage,
} from '../js/offline.js';

const TOTAL = 1189;

export default function OfflineBibles() {
  const [counts, setCounts] = useState({});
  const [busy, setBusy] = useState(null);   // translation key being downloaded
  const [progress, setProgress] = useState(0);
  const [msg, setMsg] = useState('');
  const abortRef = useRef(null);

  const refresh = async () => {
    const next = {};
    for (const k of Object.keys(TRANSLATIONS)) next[k] = await cachedChapterCount(k);
    setCounts(next);
  };

  useEffect(() => { if (offlineSupported()) refresh(); }, []);
  useEffect(() => () => abortRef.current?.abort(), []);

  if (!offlineSupported()) return null;

  const start = async (k) => {
    if (!navigator.onLine) { setMsg('You need to be online to download.'); return; }
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setBusy(k); setProgress(0); setMsg('');
    await requestPersistentStorage();
    try {
      const { failed } = await downloadTranslation(k, (p) => setProgress(p.done / p.total), ctrl.signal);
      setMsg(ctrl.signal.aborted ? 'Download cancelled.'
        : failed ? `${failed} chapters failed — tap Download again to retry.`
        : `${TRANSLATIONS[k]} is ready offline.`);
    } catch (e) {
      setMsg(e?.name === 'QuotaExceededError' ? 'Not enough storage on this device.' : 'Download failed. Check your connection and retry.');
    }
    setBusy(null);
    refresh();
  };

  return (
    <div className="setting-group">
      <div className="section-title">Offline Bibles</div>
      <p>Download a translation to read it with no internet (about 8 MB each).</p>
      {Object.entries(TRANSLATIONS).map(([k, label]) => {
        const n = counts[k] || 0;
        const full = n >= TOTAL;
        const active = busy === k;
        return (
          <div key={k} style={{ display: 'flex', alignItems: 'center', gap: '10px', margin: '8px 0', flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: '140px' }}>
              <div>{label}</div>
              <div style={{ fontSize: '12px', color: 'var(--muted)' }}>
                {active ? `Downloading… ${Math.round(progress * 100)}%` : full ? '✓ Available offline' : n ? `${n} of ${TOTAL} chapters saved` : 'Not downloaded'}
              </div>
            </div>
            {active ? (
              <button className="opt-btn" onClick={() => abortRef.current?.abort()}>Cancel</button>
            ) : (
              <>
                {!full && <button className="opt-btn" disabled={!!busy} onClick={() => start(k)}>{n ? 'Resume' : 'Download'}</button>}
                {n > 0 && <button className="opt-btn" disabled={!!busy} onClick={async () => { await removeTranslation(k); refresh(); }}>Remove</button>}
              </>
            )}
          </div>
        );
      })}
      {msg && <p role="status" style={{ fontSize: '13px' }}>{msg}</p>}
    </div>
  );
}
