import { LanguageProvider, useTranslation } from '../src/contexts/LanguageContext';
import { ui } from '../src/i18n/languageStore';
import { TrashIcon } from './TrashIcon.jsx';
import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { excludedCardVersionsStore, getExcludedCardManagementCount, getTotalExcludedCount, isSquadOvrRangeCustom } from '../utils/excludedCardVersions.js';
import { searchExclusionCards, fetchExcludedCardDetails, EXCLUSION_SEARCH_PAGE_SIZE,
  exclusionCardName, exclusionCardLabel } from '../utils/exclusionCardSearch.js';

const LIMIT_OPTIONS = [{ label: 'Any', value: null }, { label: 'Exclude', value: 0 }, ...[1, 2, 3, 4, 5].map(value => ({ label: String(value), value }))];

const formatVersion = version => String(version ?? '').replace(/^special_/i, '').replace(/_/g, ' ').toUpperCase().trim();

function CardSummary({ card, fallbackName }) {
  const club = (Array.isArray(card?.clubs) ? card.clubs[0] : card?.clubs)?.name;
  const positions = (card?.card_positions ?? []).map(row => (Array.isArray(row.positions) ? row.positions[0] : row.positions)?.name).filter(Boolean).join(' / ');
  return <>
    <div className="exclusion-card-art" style={card?.background_url ? { backgroundImage: `url(${JSON.stringify(card.background_url)})` } : undefined}>
      {card?.image_url && <img src={card.image_url} alt="" onError={event => { event.currentTarget.hidden = true; }} />}
      <strong>{card?.overall ?? '—'}</strong>
    </div>
    <div className="exclusion-card-info">
      <strong>{card ? exclusionCardName(card) : fallbackName}</strong>
      <span>{positions || '—'} · {club || 'Unknown club'}</span>
      <span className="exclusion-card-version">{formatVersion(card?.version)}</span>
    </div>
  </>;
}

function ExclusionDialog({ supabase, onClose }) {
  const { t } = useTranslation();
  const exclusionState = useSyncExternalStore(
    excludedCardVersionsStore.subscribe, excludedCardVersionsStore.getState);
  const { excludedCardVersionIds: ids, excludedCardVersionNames: names, squadOvrRange, maxIcons, maxHeroes, maxFemalePlayers } = exclusionState;
  const totalCount = getExcludedCardManagementCount(exclusionState);
  const totalExcludedCount = getTotalExcludedCount(exclusionState);
  const [tab, setTab] = useState('search');
  const [minOvr, setMinOvr] = useState(squadOvrRange.min);
  const [maxOvr, setMaxOvr] = useState(squadOvrRange.max);
  const validRange = Number.isInteger(minOvr) && Number.isInteger(maxOvr) && minOvr >= 45 && maxOvr <= 99 && minOvr <= maxOvr;
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(0);
  const [rows, setRows] = useState([]);
  const [hasMore, setHasMore] = useState(false);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [detailError, setDetailError] = useState('');
  const [detailLoading, setDetailLoading] = useState(false);
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const [searchRetry, setSearchRetry] = useState(0);
  const [detailRetry, setDetailRetry] = useState(0);
  const [selected, setSelected] = useState([]);
  const cache = useRef(new Map(Object.entries(exclusionState.excludedCardVersionCards ?? {})));
  const [, refreshDetails] = useState(0);
  const panel = useRef(null);
  const input = useRef(null);
  const selectAll = useRef(null);
  const selectedIds = ids.filter(id => selected.includes(id));
  const idsKey = JSON.stringify(ids);
  const hasOvrRule = isSquadOvrRangeCustom(squadOvrRange);
  useEffect(() => {
    setMinOvr(squadOvrRange.min);
    setMaxOvr(squadOvrRange.max);
  }, [squadOvrRange.min, squadOvrRange.max]);

  function resetOvrRange() {
    change(() => {
      excludedCardVersionsStore.setSquadOvrRange({ min: 45, max: 99 });
      setMinOvr(45);
      setMaxOvr(99);
    }, 'OVR range reset.');
  }

  useEffect(() => {
    const previousFocus = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    if (window.matchMedia?.('(pointer: fine)').matches) input.current?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, []);

  useEffect(() => {
    setSelected(previous => previous.filter(id => ids.includes(id)));
  }, [idsKey]);

  useEffect(() => {
    if (selectAll.current) selectAll.current.indeterminate = selectedIds.length > 0 && selectedIds.length < ids.length;
  }, [selectedIds.length, ids.length, tab]);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setSearchError('');
    if (keyword.trim().length < 2) {
      setRows([]); setHasMore(false); setSearchLoading(false);
      return () => { active = false; controller.abort(); };
    }
    setSearchLoading(true);
    const timer = setTimeout(async () => {
      try {
        const cards = await searchExclusionCards(supabase, {
          keyword, offset: page * EXCLUSION_SEARCH_PAGE_SIZE, signal: controller.signal,
        });
        if (!active) return;
        cards.forEach(card => cache.current.set(String(card.id), card));
        setRows(previous => page === 0 ? cards : [...new Map([...previous, ...cards].map(card => [String(card.id), card])).values()]);
        setHasMore(cards.length === EXCLUSION_SEARCH_PAGE_SIZE);
      } catch (error) {
        if (active) setSearchError(error.message || 'Unable to search cards.');
      } finally {
        if (active) setSearchLoading(false);
      }
    }, page === 0 ? 300 : 0);
    return () => { active = false; clearTimeout(timer); controller.abort(); };
  }, [keyword, page, supabase, searchRetry]);

  useEffect(() => {
    if (tab !== 'excluded') return;
    let active = true;
    const controller = new AbortController();
    const missing = ids.filter(id => !cache.current.has(id));
    setDetailError('');
    setDetailLoading(missing.length > 0);
    if (missing.length) fetchExcludedCardDetails(supabase, missing, controller.signal).then(cards => {
      if (!active) return;
      missing.forEach(id => cache.current.set(id, null));
      cards.forEach(card => cache.current.set(String(card.id), card));
      refreshDetails(value => value + 1);
    }).catch(error => {
      if (active) setDetailError(error.message || 'Unable to load card details.');
    }).finally(() => { if (active) setDetailLoading(false); });
    return () => { active = false; controller.abort(); };
  }, [tab, idsKey, supabase, detailRetry]);

  function change(action, message) {
    try { action(); setActionError(''); setNotice(message); }
    catch (error) { setActionError(error.message); }
  }

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 5000);
    return () => clearTimeout(timer);
  }, [notice]);

  function applyOvrRange(min = minOvr, max = maxOvr) {
    if (!Number.isInteger(min) || !Number.isInteger(max) || min < 45 || max > 99 || min > max) return;
    change(() => {
      excludedCardVersionsStore.setSquadOvrRange({ min, max });
      setMinOvr(min);
      setMaxOvr(max);
    }, 'Auto build OVR range updated.');
  }

  function handleKeyDown(event) {
    if (event.key === 'Escape') { event.stopPropagation(); onClose(); }
    if (event.key !== 'Tab') return;
    const focusable = [...panel.current.querySelectorAll('button:not(:disabled), input:not(:disabled), [tabindex="0"]')]
      .filter(node => !node.closest('[hidden]') && node.tabIndex !== -1);
    const first = focusable[0], last = focusable.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  }

  return createPortal(<div data-i18n-react className="modal exclusion-manager-modal" onKeyDown={handleKeyDown}>
    <div className="modal-backdrop" onClick={onClose} />
    <section ref={panel} className="modal-panel exclusion-manager-panel" role="dialog" aria-modal="true" aria-labelledby="exclusion-manager-title">
      <header className="modal-header">
        <div><p className="eyebrow">{ui('AUTO BUILD')}</p><div className="exclusion-title-row"><h2 id="exclusion-manager-title">{t.modals.excludedTitle} ({totalExcludedCount})</h2>
        {totalExcludedCount > 0 && <button type="button" className="exclusion-clear" onClick={() => change(() => {
          excludedCardVersionsStore.clear(); setSelected([]);
          document.getElementById(tab === 'search' ? 'exclusion-card-search' : 'exclusion-tab-excluded').focus();
        }, 'Exclusions cleared.')}>{ui('Clear All')}</button>}
        </div></div>
        <button className="modal-close" type="button" aria-label={ui('Close Excluded Cards')} onClick={onClose}>×</button>
      </header>
      <p className="exclusion-manager-description">{t.modals.excludedDesc}</p>
      <p className="exclusion-manager-help">{ui('Only the selected card versions will be excluded. Other versions of the player remain available in the pool.')}</p>
      <div className="exclusion-manager-tabs" role="tablist" aria-label={ui('Excluded Cards tabs')}>
        {[['search', 'Search & Exclude'], ['excluded', ui('Active Exclusions ({count})', { count: totalCount })]].map(([key, label]) =>
          <button key={key} id={`exclusion-tab-${key}`} role="tab" type="button" aria-selected={tab === key}
            aria-controls={`exclusion-panel-${key}`} tabIndex={tab === key ? 0 : -1} onClick={() => setTab(key)}
            onKeyDown={event => {
              if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
                event.preventDefault();
                const next = event.key === 'Home' ? 'search' : event.key === 'End' ? 'excluded' : tab === 'search' ? 'excluded' : 'search';
                setTab(next); document.getElementById(`exclusion-tab-${next}`).focus();
              }
            }}>{ui(label)}</button>)}
      </div>
      <div id="exclusion-panel-search" role="tabpanel" aria-labelledby="exclusion-tab-search" hidden={tab !== 'search'}>
        <label className="exclusion-search-label" htmlFor="exclusion-card-search">{ui('Search Player / Card')}</label>
        <input ref={input} id="exclusion-card-search" className="exclusion-card-search" type="search" autoComplete="off"
          placeholder={ui('Enter player name...')} value={keyword} onChange={event => {
            setKeyword(event.target.value); setPage(0); setRows([]); setHasMore(false);
          }} />
        <div className={`exclusion-card-list exclusion-search-results${rows.length ? ' is-scrollable' : ''}`} aria-busy={searchLoading}>
          {keyword.trim().length < 2 && <p>{ui('Enter at least 2 characters to search for cards to exclude.')}</p>}
          {rows.map(card => {
            const id = String(card.id), banned = ids.includes(id);
            return <div className="exclusion-card-row" key={id}>
              <CardSummary card={card} />
              <button type="button" className="exclusion-toggle" aria-pressed={banned}
                aria-label={`${exclusionCardLabel(card)} ${ui(banned ? 'Remove exclusion' : 'Exclude')}`}
                onClick={() => change(() => banned ? excludedCardVersionsStore.unban(id) : excludedCardVersionsStore.ban(id, exclusionCardLabel(card), card),
                  banned ? 'Card exclusion removed.' : 'Card excluded.')}>{ui(banned ? '✅ Excluded' : '🚫 Exclude')}</button>
            </div>;
          })}
          {searchLoading && <p role="status">{ui('Searching cards…')}</p>}
          {!searchLoading && !searchError && keyword.trim().length >= 2 && !rows.length && <p>{ui('No results found.')}</p>}
          {searchError && <p role="alert">{ui(searchError)} <button type="button" onClick={() => setSearchRetry(value => value + 1)}>{ui('Try Again')}</button></p>}
          {hasMore && !searchError && <button type="button" className="exclusion-load-more" disabled={searchLoading} onClick={() => setPage(value => value + 1)}>{ui('Load More')}</button>}
        </div>
        <fieldset className="exclusion-settings-group exclusion-ovr">
          <legend>{ui('Squad OVR Range')}</legend>
          <div className="exclusion-ovr-fields">
            {[['min', 'Min OVR', minOvr, setMinOvr], ['max', 'Max OVR', maxOvr, setMaxOvr]].map(([key, label, value, setValue]) =>
              <div key={key}>
                <label htmlFor={`exclusion-ovr-${key}`}>{ui(label)}</label>
                <input id={`exclusion-ovr-${key}`} type="number" min="45" max="99" step="1" value={value}
                  onChange={event => setValue(event.target.value === '' ? '' : Number(event.target.value))} />
                <input type="range" aria-label={`${label} slider`} min="45" max="99" step="1"
                  value={value === '' ? (key === 'min' ? 45 : 99) : value} onChange={event => {
                    const next = Number(event.target.value);
                    setValue(next);
                    if (key === 'min' && next > maxOvr) setMaxOvr(next);
                    if (key === 'max' && next < minOvr) setMinOvr(next);
                  }} />
              </div>)}
          </div>
          <div className="exclusion-ovr-chips">
            {[[45, 64, 'Max 64'], [45, 74, 'Max 74'], [75, 99, 'Min 75']].map(([min, max, label]) =>
              <button key={label} type="button" aria-pressed={squadOvrRange.min === min && squadOvrRange.max === max}
                onClick={() => applyOvrRange(min, max)}>{ui(label)}</button>)}
            <button type="button" className="exclusion-ovr-reset" onClick={resetOvrRange}>{ui('Reset')}</button>
            <button type="button" className="exclusion-ovr-submit" disabled={!validRange} onClick={() => applyOvrRange()}>
              {ui('Apply to Builder')}
            </button>
          </div>
          {!validRange && <p role="alert">{ui('Enter whole numbers from 45 to 99. Min OVR must not exceed Max OVR.')}</p>}
          <p>{ui('Candidate pool: OVR {min} – {max}. Applying a new range overwrites previous settings.', { min: squadOvrRange.min, max: squadOvrRange.max })}</p>
        </fieldset>
        <fieldset className="exclusion-settings-group exclusion-special-limits">
          <legend>{ui('Card & Player Limits')}</legend>
          <p>{ui('Exclude = None allowed, 1~5 = Max allowed')}</p>
          {[
            ['Max Female', maxFemalePlayers === 'any' ? null : maxFemalePlayers === 'exclude' ? 0 : maxFemalePlayers,
              value => excludedCardVersionsStore.setMaxFemalePlayers(value === null ? 'any' : value === 0 ? 'exclude' : value)],
            ['Max Icons', maxIcons, excludedCardVersionsStore.setMaxIcons],
            ['Max Heroes', maxHeroes, excludedCardVersionsStore.setMaxHeroes],
          ].map(([label, value, setter]) =>
            <div className="exclusion-special-row" key={label}>
              <span>{ui(label)}</span>
              <div role="group" aria-label={label} className="exclusion-special-options">
                {LIMIT_OPTIONS.map(opt => <button key={opt.label} type="button" aria-pressed={value === opt.value}
                  className={opt.value === 0 ? 'is-exclude' : ''}
                  onClick={() => change(() => setter(opt.value), `${label} updated.`)}>{ui(opt.label)}</button>)}
              </div>
            </div>)}
        </fieldset>
      </div>
      <div id="exclusion-panel-excluded" role="tabpanel" aria-labelledby="exclusion-tab-excluded" hidden={tab !== 'excluded'}>
        {hasOvrRule && <div className="exclusion-ovr-rule" role="status">
          <strong>{ui('🎯 OVR {min} ~ {max} only in squad', { min: squadOvrRange.min, max: squadOvrRange.max })}</strong>
          <button type="button" aria-label={ui('Remove OVR range')} onClick={resetOvrRange}>{ui('✕ Cancel')}</button>
        </div>}
        {maxFemalePlayers !== 'any' && <div className="exclusion-ovr-rule exclusion-female-rule" role="status">
          <strong>{ui('Max Female Players: {count}', { count: maxFemalePlayers === 'exclude' ? ui('Exclude') : maxFemalePlayers })}</strong>
          <button type="button" aria-label={ui('Remove female player limit')} onClick={() => change(() => {
            excludedCardVersionsStore.setMaxFemalePlayers('any');
            document.getElementById('exclusion-tab-excluded').focus();
          }, 'Female player limit reset to Any.')}>{ui('✕ Cancel')}</button>
        </div>}
        <label className="exclusion-select-all"><input ref={selectAll} type="checkbox" disabled={!ids.length}
          checked={ids.length > 0 && selectedIds.length === ids.length} onChange={event => setSelected(event.target.checked ? [...ids] : [])} />{ui('Select / Deselect All')}</label>
        {detailLoading && <p role="status">{ui('Loading excluded cards…')}</p>}
        {detailError && <p role="alert">{ui(detailError)} <button type="button" onClick={() => setDetailRetry(value => value + 1)}>{ui('Try Again')}</button></p>}
        <div id="excluded-card-versions-list" className="exclusion-card-list">
          {!ids.length && <p>{ui('No cards currently excluded.')}</p>}
          {ids.map(id => <div className="exclusion-card-row" key={id}>
            <input type="checkbox" aria-label={`Select ${names[id]}`} checked={selectedIds.includes(id)} onChange={event =>
              setSelected(previous => event.target.checked ? [...previous, id] : previous.filter(value => value !== id))} />
            <CardSummary card={cache.current.get(id)} fallbackName={names[id]} />
            <button type="button" className="exclusion-toggle" aria-label={`Remove exclusion for ${names[id] || id}`}
              onClick={() => change(() => excludedCardVersionsStore.unban(id), 'Card exclusion removed.')}>{ui('Remove')}</button>
          </div>)}
        </div>
        <footer className="exclusion-bulk-actions">
          <span>{ui('{count} selected', { count: selectedIds.length })}</span>
          <button type="button" disabled={!selectedIds.length} onClick={() => change(() => {
            excludedCardVersionsStore.unbanMany(selectedIds); setSelected([]);
            document.getElementById('exclusion-tab-excluded').focus();
          }, 'Selected card exclusions removed.')}>{ui('Remove Selected')}</button>
          <button type="button" className="exclusion-clear" disabled={!totalExcludedCount} onClick={() => change(() => {
            excludedCardVersionsStore.clear(); setSelected([]);
            document.getElementById('exclusion-tab-excluded').focus();
          }, 'Exclusions cleared.')}>{ui('Clear All')}</button>
        </footer>
      </div>
      {actionError && <p className="exclusion-action-message" role="alert">{ui(actionError)}</p>}
      {notice && <p className="exclusion-action-message exclusion-toast" role="status">{ui(notice)}</p>}
    </section>
  </div>, document.body);
}

export function ExcludedCardVersionsManager(props) {
  return <LanguageProvider><ExcludedCardVersionsManagerContent {...props} /></LanguageProvider>;
}
function ExcludedCardVersionsManagerContent({ supabase }) {
  const { t } = useTranslation();
  const exclusionState = useSyncExternalStore(excludedCardVersionsStore.subscribe, excludedCardVersionsStore.getState);
  const totalCount = getExcludedCardManagementCount(exclusionState);
  const totalExcludedCount = getTotalExcludedCount(exclusionState);
  const [open, setOpen] = useState(false);
  const [clearError, setClearError] = useState('');
  return <section data-i18n-react className="excluded-card-versions-manager">
    <div className="settings-inline-control">
    <button type="button" className="excluded-card-versions-toggle" aria-haspopup="dialog" aria-expanded={open}
      onClick={() => setOpen(true)}><span className="settings-trigger-content"><span className="settings-trigger-icon" aria-hidden="true">🚫</span><span className="settings-trigger-label">{t.squad.excludedCards} ({totalExcludedCount})</span></span></button>
    {<button disabled={totalExcludedCount === 0} type="button" className="settings-inline-clear" aria-label={ui('Clear excluded cards')} title={ui('Clear excluded cards')} onClick={event => {
      event.stopPropagation();
      try { excludedCardVersionsStore.clear(); setClearError(''); }
      catch (error) { setClearError(error.message); }
    }}><TrashIcon /></button>}
    </div>
    {clearError && <p role="alert">{ui(clearError)}</p>}
    {open && <ExclusionDialog supabase={supabase} onClose={() => setOpen(false)} />}
  </section>;
}
