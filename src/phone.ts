import { telegramDraft, telegramLink, isTelegramRecipient } from './telegram';
import { showDraftQr } from './draft-qr';
import type { Act, Action, PhoneView } from './view';
import { readTabState, writeTabState } from './tab-storage';
import { attendanceLabel, contactEvidence, contactOpener, criterionLabel, meetingPlace } from './contact-context';

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, c => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!
));

interface Editor {
  note?: string;
  recipient?: string;
  message?: string;
  seed?: string;
}

const edits = new Map<string, Editor>();
let lastPanel = '';

function profiles(view: PhoneView) {
  const p = view.person!;
  const networks = [
    { title: 'Telegram', handle: p.socials.telegram, base: 'https://t.me/' },
    { title: 'X', handle: p.socials.x, base: 'https://x.com/' },
    { title: 'LinkedIn', handle: p.socials.linkedin, base: 'https://www.linkedin.com/in/' },
  ];
  return networks.filter(s => s.handle).map(s => {
    const label = escapeHtml(s.title) + ' · ' + escapeHtml(s.handle!);
    if (view.demo) return `<span class="social-chip">${label}</span>`;
    return `<a class="social-chip" href="${s.base}${encodeURIComponent(s.handle!)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  }).join('') || '<span class="social-muted">No social profiles listed</span>';
}


function eventRow(event: { id: string; name: string; detail: string }, action: 'choose' | 'choose-search') {
  return `<button class="event-card" data-action="${action}" data-id="${escapeHtml(event.id)}">
    <span class="event-card-copy"><strong>${escapeHtml(event.name)}</strong><small>${escapeHtml(event.detail)}</small></span>
    <span class="event-arrow" aria-hidden="true">→</span></button>`;
}

function recentEvent(event: PhoneView['events'][number]) {
  const count = event.savedCount ?? 0;
  if (!count) return eventRow(event, 'choose');
  return `<div class="recent-event-with-saved">
    ${eventRow(event, 'choose')}
    <button class="saved-shortcut" data-action="open-saved-conference" data-id="${escapeHtml(event.id)}"
      aria-label="Open ${count} saved contacts for ${escapeHtml(event.name)}">${count} saved</button>
  </div>`;
}

function conferenceList(v: PhoneView) {
  const choosing = v.searchChoices.length > 0;
  const inProgress = Boolean(v.searchStage);
  const query = v.reviewingTranscript ? v.transcript : v.searchText;
  return `<section class="events-panel">
    <div class="events-heading"><h1>${v.demo ? 'Choose a conference' : 'Find people to meet'}</h1></div>
    ${v.demo ? '' : `<form id="search-form" class="search-form">
      <label for="search-input">${v.reviewingTranscript ? 'Review your voice request' : 'Which event and who do you want to meet?'}</label>
      <textarea id="search-input" rows="2" maxlength="2000" required placeholder="Find seed investors at Super Demo Day" ${inProgress ? 'readonly' : ''}>${escapeHtml(query)}</textarea>
      <div class="search-actions">
        ${inProgress
          ? '<button type="button" class="quiet-button" data-action="cancel-search">Cancel search</button>'
          : `${v.canResumeSearch ? '<button class="secondary-button" type="button" data-action="resume-search">Resume search</button><button class="quiet-button" id="submit-search">Start new search</button>' : '<button class="secondary-button" id="submit-search">Find matches</button>'}
            ${v.reviewingTranscript ? '<button type="button" class="quiet-button" data-action="dismiss-voice">Discard transcript</button>' : ''}`}
      </div>
      ${inProgress ? `<p class="search-progress" role="status">${choosing ? '' : '<span class="search-spinner" aria-hidden="true"></span>'}${escapeHtml(v.searchStage)}</p>` : ''}
      ${v.searchError ? `<p class="search-error" role="alert">${escapeHtml(v.searchError)}</p>` : ''}
      ${v.voiceStatus ? `<p class="search-progress" role="status">${escapeHtml(v.voiceStatus)}</p>` : ''}
      ${!inProgress && !v.reviewingTranscript && !v.voiceStatus ? '<small class="search-hint">Paste a Luma link or hold the touchpad on your G2 to speak.</small>' : ''}
    </form>
    ${choosing ? `<div class="event-list" aria-label="Matching events">${v.searchChoices.map(e => eventRow(e, 'choose-search')).join('')}</div>` : ''}`}
    ${v.events.length ? `<section class="recent-events"><h2>${v.demo ? 'Demo events' : 'Recent conferences'}</h2><div class="event-list">${v.events.map(recentEvent).join('')}</div></section>` : ''}
    ${v.demo ? '' : `<details class="profile-editor" id="private-profile-panel">
      <summary>Private matching profile</summary>
      <label for="private-profile">Your role, goals or interests</label>
      <textarea id="private-profile" rows="2" maxlength="1600">${escapeHtml(v.profile)}</textarea>
      <button class="save-button" id="save-profile">Save privately</button>
      ${v.profileNotice ? `<p role="status" class="search-hint">${escapeHtml(v.profileNotice)}</p>` : ''}
    </details>`}
  </section>`;
}

function nav(v: PhoneView) {
  const current = v.events.find(e => e.id === v.eventId);
  const hasAgenda = v.mode === 'saved' && v.savedCount > 0;
  return `<button class="quiet-button back-button" data-action="events">← Conferences</button>
    <div class="event-heading">
      <label class="visually-hidden" for="conference">Conference</label>
      <select id="conference" class="event-picker">${v.events.map(e => `<option value="${escapeHtml(e.id)}" ${e.id === v.eventId ? 'selected' : ''}>${escapeHtml(e.name)}</option>`).join('')}</select>
      ${current?.detail ? `<p class="event-detail">${escapeHtml(current.detail)}</p>` : ''}
    </div>
    <nav class="mode-tabs${hasAgenda ? ' has-agenda' : ''}" aria-label="Conference navigation">
      <button class="mode-tab ${v.mode === 'people' ? 'is-active' : ''}" data-action="people" aria-pressed="${v.mode === 'people'}">${v.demo ? 'All attendees' : v.results?.mode === 'browse' ? 'Public profiles' : 'Your matches'}</button>
      <button class="mode-tab ${v.mode === 'saved' ? 'is-active' : ''}" data-action="saved" aria-pressed="${v.mode === 'saved'}">Saved contacts <span class="tab-count">${v.savedCount}</span></button>
      ${hasAgenda ? `<button class="mode-tab agenda-toggle" id="agenda-toggle"
        data-action="${v.agendaOpen ? 'close-agenda' : 'agenda'}" aria-pressed="${v.agendaOpen}">Agenda</button>` : ''}
    </nav>`;
}

function resultContext(v: PhoneView) {
  const context = v.results;
  if (v.demo || v.mode !== 'people' || !context) return '';
  if (context.mode === 'browse') return `<section class="result-context">
    <div><strong>Public profiles</strong><p>Showing ${v.total} of ${context.rosterSize} public profiles.</p></div>
    <button class="quiet-button" data-action="back-to-matches" ${v.searchStage ? 'disabled' : ''}>Back to matches</button>
  </section>`;
  return `<section class="result-context"><div><strong>Search goal</strong><p>${escapeHtml(context.goal)}</p></div>
    ${v.total ? `<button class="quiet-button" data-action="refine" ${v.searchStage ? 'disabled' : ''}>Edit goal</button>` : ''}
  </section>`;
}

function resultSearchStatus(v: PhoneView) {
  if (v.mode === 'events' || !(v.searchStage || v.searchError || v.canResumeSearch)) return '';
  return `<div class="result-context">
    ${v.searchStage ? `<p class="search-progress" role="status"><span class="search-spinner" aria-hidden="true"></span>${escapeHtml(v.searchStage)}</p>`
      : v.searchError ? `<p class="search-error" role="alert">${escapeHtml(v.searchError)}</p>` : ''}
    ${v.searchStage ? '<button class="quiet-button" data-action="cancel-search">Cancel search</button>'
      : v.canResumeSearch ? '<button class="quiet-button" data-action="resume-search">Resume search</button>' : ''}
  </div>`;
}

function contactIndex(v: PhoneView) {
  if (v.people.length < 2) return '';
  const title = v.mode === 'saved' ? 'Browse saved contacts' : v.demo ? 'Browse attendees'
    : v.results?.mode === 'browse' ? 'Browse profiles' : 'Browse matches';
  return `<details class="contact-index" id="contact-index" ${v.mode === 'saved' ? 'open' : ''}>
    <summary id="contact-index-summary">${title}</summary>
    ${v.people.length >= 3 ? '<label class="visually-hidden" for="contact-filter">Filter contacts by name, role, or company</label><input id="contact-filter" type="search" placeholder="Name, role, or company" autocomplete="off">' : ''}
    <div class="contact-index-list">${v.people.map(person => `<button
    class="event-card" data-action="open-person" data-id="${escapeHtml(person.id)}" aria-pressed="${person.id === v.person?.id}">
    <span class="event-card-copy"><strong>${escapeHtml(person.name)}</strong><small>${escapeHtml(person.identity)}</small></span>
    ${person.saved || person.met ? `<span class="saved-row-status">${person.met ? 'Met' : 'Saved'}</span>` : ''}
  </button>`).join('')}</div>
  <p id="contacts-no-results" class="search-hint" role="status" hidden>No contacts match your filter.</p></details>`;
}

function removalNotice(v: PhoneView) {
  const removed = v.undoRemoval;
  if (!removed) return '';
  return `<section class="removal-notice">
    <p role="status">${escapeHtml(removed.error || `${removed.name} removed from saved contacts.`)}</p>
    <button class="quiet-button" data-action="restore-saved" data-id="${escapeHtml(removed.id)}"
      ${removed.pending ? 'disabled' : ''}>${removed.pending ? 'Restoring…' : 'Undo'}</button>
  </section>`;
}

function savedAgenda(v: PhoneView) {
  const agenda = v.savedAgenda;
  if (!agenda) return '';
  return `<section class="agenda-view">
    <header><h1>Saved agenda</h1><p class="search-hint">Published program · Local event time</p></header>
    ${agenda.groups.length ? agenda.groups.map(group => `<section class="agenda-slot">
      <h2>${escapeHtml(group.time)}</h2>
      <div class="agenda-people">${group.contacts.map(person => `<button class="event-card" data-action="open-person" data-id="${escapeHtml(person.id)}">
        <span class="event-card-copy"><strong>${escapeHtml(person.name)}</strong>
          <small>${escapeHtml([person.identity, person.place].filter(Boolean).join(' · '))}</small></span>
        ${person.met ? '<span class="saved-row-status">Met</span>' : '<span class="event-arrow" aria-hidden="true">→</span>'}
      </button>`).join('')}</div>
    </section>`).join('') : '<p class="agenda-empty">No clear program times for these saved contacts.</p>'}
    ${agenda.unscheduled && agenda.groups.length ? `<p class="agenda-empty">${agenda.unscheduled} saved ${agenda.unscheduled === 1 ? 'contact has' : 'contacts have'} no clear program time.</p>` : ''}
    <button class="quiet-button" data-action="close-agenda">← Back to saved contacts</button>
  </section>`;
}

function evidencePanel(v: PhoneView) {
  if (!v.person) return '';
  const { reason, primary, more } = contactEvidence(v.person);
  if (!reason && !more.length) return '';
  const label = primary || more.length ? 'Public sources' : 'Profile context';
  const link = (source: { url: string; label: string }) => `<a href="${escapeHtml(source.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(source.label)} ↗</a>`;
  return `<details class="contact-extra evidence-panel" id="person-evidence">
    <summary id="evidence-heading">${label}</summary>
    ${reason ? `<section class="evidence-item">
      ${primary ? link(primary) : ''}
      <p>${escapeHtml(reason)}</p>
    </section>` : ''}
    ${more.map(source => `<section class="evidence-item">${link(source)}
      ${source.quote ? `<p>${escapeHtml(source.quote)}</p>` : ''}</section>`).join('')}
  </details>`;
}

function goalCheck(v: PhoneView) {
  const match = v.goalMatch;
  if (!match) return '';
  return `<section class="goal-check" aria-label="Goal check">
    <h2>Goal check</h2>
    ${match.supported.length ? `<ul class="goal-terms" aria-label="Supported by public details">${match.supported.map(criterion =>
      `<li><span aria-hidden="true">✓</span> ${escapeHtml(criterionLabel(criterion))}</li>`).join('')}</ul>` : ''}
    ${match.unconfirmed.length ? `<p><strong>Unconfirmed</strong> ${escapeHtml(match.unconfirmed.map(criterionLabel).join(' · '))}</p>` : ''}
  </section>`;
}

function contactCard(v: PhoneView) {
  const p = v.person;
  if (!p) {
    const saved = v.mode === 'saved';
    if (!saved && !v.demo) {
      const size = v.results?.rosterSize;
      if (size === 0) return `<section class="empty-state"><h2>No public profiles found</h2>
        <p>The sources for this event did not list any people we could show.</p>
        <button class="secondary-button" data-action="events">Choose another event</button></section>`;
      const browse = v.results?.mode === 'match' && size ? Math.min(size, 10) : 0;
      return `<section class="empty-state"><h2>No matches for this goal</h2>
        <p>${browse ? `${size} public profiles are available for this event.` : 'Try changing who you want to meet.'}</p>
        <div class="empty-actions">
          <button class="secondary-button" data-action="refine" ${v.searchStage ? 'disabled' : ''}>Edit goal</button>
          ${browse ? `<button class="quiet-button" data-action="browse-public" ${v.searchStage ? 'disabled' : ''}>Browse ${browse} public ${browse === 1 ? 'profile' : 'profiles'}</button>` : ''}
        </div></section>`;
    }
    const heading = saved ? 'No saved contacts here yet' : v.demo ? 'No attendees yet' : 'No matches for this goal';
    return `<section class="empty-state"><h2>${heading}</h2>
      <p>${saved ? 'Save someone from a contact card to find them here.' : 'Try changing who you want to meet.'}</p>
      <button class="secondary-button" data-action="${saved ? 'people' : 'events'}">${saved ? 'Back to matches' : 'Change search'}</button></section>`;
  }
  const initials = p.name.trim().split(/\s+/).slice(0, 2).map(part => Array.from(part)[0]).join('');
  const conference = v.events.find(e => e.id === v.eventId);
  const place = meetingPlace(p, conference);
  const attendance = attendanceLabel(p);
  const opener = contactOpener(p);
  const canDraft = p.socials.telegram || (!v.demo && conference?.shareUrl);
  return `<section class="person-panel">
    ${contactIndex(v)}
    <div class="person-controls" aria-label="Browse contacts">
      <span class="match-label">${v.position} of ${v.total}</span>
      <button class="round-button" data-action="prev" aria-label="Previous contact" ${v.position <= 1 ? 'disabled' : ''}>←</button>
      <button class="round-button" data-action="next" aria-label="Next contact" ${v.position >= v.total ? 'disabled' : ''}>→</button>
    </div>
    <article class="person-card">
      <header class="contact-header">
        <div class="person-avatar" aria-hidden="true">${escapeHtml(initials)}</div>
        <div class="contact-identity"><h1 id="contact-title" tabindex="-1">${escapeHtml(p.name)}</h1>
        <p class="person-role">${escapeHtml([p.role, p.company].filter(Boolean).join(' · '))}</p></div>
        ${v.met || v.saved ? `<span class="saved-row-status">${v.met ? 'Met' : 'Saved'}</span>` : ''}
      </header>
      ${attendance || place ? `<div class="event-context">
        ${attendance ? `<span class="attendance-tag">${attendance}</span>` : ''}
        ${place ? `<div class="place-chip"><strong>${escapeHtml(place.value)}</strong><small>${escapeHtml(place.label)}</small></div>` : ''}
      </div>` : ''}
      ${opener ? `<div class="opener-panel"><div class="reason-label">Conversation starter</div><p>${escapeHtml(opener)}</p></div>` : ''}
      ${goalCheck(v)}
      <div class="socials">${profiles(v)}</div>
      <div class="contact-actions">
        <button class="save-button ${v.saved ? 'is-saved' : ''}" data-action="${v.saved ? 'unsave' : 'save'}" ${v.savingContact ? 'disabled' : ''}>${v.saved ? 'Remove from saved' : 'Save contact'}</button>
        <button class="meet-button" data-action="${v.met ? 'unmeet' : 'meet'}" ${v.savingContact ? 'disabled' : ''}>${v.met ? 'Undo met' : 'Mark as met'}</button>
        <button class="save-button" data-action="edit-note">${v.note ? 'Edit note' : 'Add a note'}</button>
        ${canDraft ? '<button class="telegram-button" data-action="telegram">Telegram draft</button>' : ''}
      </div>
      ${v.handoff !== 'note' && (v.savingContact || v.notice) ? `<p class="phone-notice" role="status">${v.savingContact ? 'Saving…' : escapeHtml(v.notice)}</p>` : ''}
      ${v.note ? `<section class="contact-extra"><h2>Your note</h2><p class="saved-note">${escapeHtml(v.note)}</p></section>` : ''}
      ${evidencePanel(v)}
    </article>
  </section>`;
}

function wireContactFilter(panel: HTMLDetailsElement, value: string) {
  const input = panel.querySelector<HTMLInputElement>('#contact-filter');
  if (!input) return;
  const blank = panel.querySelector<HTMLElement>('#contacts-no-results')!;
  const normalize = (text: string) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase();
  const rows = Array.from(panel.querySelectorAll<HTMLButtonElement>('[data-action="open-person"]'), row => ({
    row, index: normalize(row.querySelector('.event-card-copy')?.textContent ?? ''),
  }));
  function applyFilter() {
    const terms = normalize(input!.value).trim().split(/\s+/).filter(Boolean);
    for (const { row, index } of rows) row.hidden = !terms.every(term => index.includes(term));
    blank.hidden = rows.some(({ row }) => !row.hidden);
  }
  input.value = value;
  input.oninput = applyFilter;
  applyFilter();
}

function panel(v: PhoneView, editor: Editor) {
  const close = '<button class="handoff-close" data-action="close-handoff" aria-label="Close">×</button>';
  if (v.handoff === 'refine') {
    const conference = v.events.find(event => event.id === v.eventId);
    return `<section id="handoff" class="handoff-panel">${close}<h2>Edit search goal</h2>
      ${conference ? `<p class="search-hint">${escapeHtml(conference.name)}</p>` : ''}
      <form id="refine-form">
        <label for="refine-input">Who do you want to meet?</label>
        <textarea id="refine-input" rows="2" maxlength="2000" required ${v.searchStage ? 'readonly' : ''}>${escapeHtml(v.refineText)}</textarea>
        <button class="secondary-button" ${v.searchStage ? 'disabled' : ''}>Find matches</button>
      </form></section>`;
  }
  if (!v.person || v.handoff === 'none' || v.handoff === 'evidence') return '';
  const name = escapeHtml(v.person.name);
  if (v.handoff === 'note') {
    const dirty = editor.note !== undefined && editor.note !== v.note;
    return `<section id="handoff" class="handoff-panel">${close}<h2>Note · ${name}</h2>
      <label for="note">What did you discuss or promise?</label>
      <textarea id="note" rows="3" maxlength="600" ${v.savingContact ? 'readonly' : ''}>${escapeHtml(editor.note ?? v.note)}</textarea>
      <small id="note-draft-status" ${dirty ? '' : 'hidden'}>Your unsaved draft stays in this tab.</small>
      <div class="note-actions">
        <button class="meet-button" id="save-note" ${v.savingContact ? 'disabled' : ''}>${v.savingContact ? 'Saving…' : 'Save note'}</button>
        <button class="quiet-button" id="discard-note" ${dirty && !v.savingContact ? '' : 'hidden'}>Discard draft</button>
      </div>
      ${v.notice && !v.savingContact ? `<p class="search-error" role="alert">${escapeHtml(v.notice)}</p>` : ''}</section>`;
  }
  return `<section id="handoff" class="handoff-panel">${close}<h2>Telegram · ${name}</h2>
    <label for="message">Message draft</label><textarea id="message" rows="4" maxlength="1200">${escapeHtml(editor.message!)}</textarea>
    <label for="recipient">Recipient’s Telegram username</label>
    <input id="recipient" autocomplete="off" spellcheck="false" placeholder="@username" value="${escapeHtml(editor.recipient ?? v.recipient)}">
    <small id="route-hint"></small><p id="validation" class="validation-error" role="status"></p>
    <div class="draft-links"><a class="telegram-open" id="open-telegram" target="_blank" rel="noopener noreferrer">Open Telegram</a>
    <button class="meet-button" id="copy-message" type="button">Copy message</button>
    <button id="show-qr" type="button" aria-expanded="false">Show QR code</button></div>
    <p id="copy-status" class="search-hint" role="status"></p>
    <figure id="qr-area" hidden><canvas aria-label="Telegram draft QR code"></canvas><figcaption>Scan with your phone camera.</figcaption></figure>
    </section>`;
}

function wireComposer(root: HTMLElement, v: PhoneView, editor: Editor, act: Act) {
  const recipient = root.querySelector<HTMLInputElement>('#recipient')!;
  const message = root.querySelector<HTMLTextAreaElement>('#message')!;
  const link = root.querySelector<HTMLAnchorElement>('#open-telegram')!;
  const qr = root.querySelector<HTMLButtonElement>('#show-qr')!;
  const copy = root.querySelector<HTMLButtonElement>('#copy-message')!;
  const copyStatus = root.querySelector<HTMLElement>('#copy-status')!;
  const figure = root.querySelector<HTMLElement>('#qr-area')!;
  const error = root.querySelector<HTMLElement>('#validation')!;
  const hint = root.querySelector<HTMLElement>('#route-hint')!;
  const shareUrl = v.events.find(event => event.id === v.eventId)?.shareUrl;
  let generation = 0;
  function showQr(visible: boolean) {
    figure.hidden = !visible;
    qr.textContent = visible ? 'Hide QR code' : 'Show QR code';
    qr.setAttribute('aria-expanded', String(visible));
  }
  function update() {
    generation++;
    showQr(false);
    copy.disabled = !message.value.trim();
    copyStatus.textContent = '';
    const user = recipient.value.trim();
    const problem = user && !isTelegramRecipient(user) ? 'Check the recipient’s Telegram username.'
      : !user && (!shareUrl || !/^https?:\/\//i.test(shareUrl)) ? 'Enter the recipient’s Telegram username.'
      : !message.value.trim() ? 'Enter a message.' : '';
    error.textContent = problem;
    hint.textContent = user ? 'The draft will open in this recipient’s chat.'
      : v.demo ? 'Without an @username, choose a chat in Telegram. A link to the hackathon page will be added.'
      : 'Without an @username, Telegram will prompt you to choose a chat and add a link to the event.';
    if (problem) link.removeAttribute('href');
    else link.href = telegramLink(user, message.value, shareUrl);
    link.setAttribute('aria-disabled', String(Boolean(problem)));
    qr.disabled = Boolean(problem);
  }
  recipient.oninput = () => { editor.recipient = recipient.value; update(); };
  message.oninput = () => { editor.message = message.value; update(); };
  const commitRecipient = () => {
    const value = recipient.value.trim().replace(/^@/, '');
    if (value !== v.recipient) act('recipient', v.person!.id, value);
  };
  link.onclick = () => { if (link.hasAttribute('href')) commitRecipient(); };
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(message.value);
      copyStatus.textContent = 'Message copied.';
    } catch {
      message.focus();
      message.select();
      copyStatus.textContent = 'Message selected. Use Copy to put it on your clipboard.';
    }
  };
  qr.onclick = async () => {
    if (!figure.hidden) { showQr(false); return; }
    const rev = ++generation;
    try {
      await showDraftQr(figure.querySelector('canvas')!, link.href);
      if (rev === generation) showQr(true);
    } catch {
      if (rev === generation) error.textContent = 'Could not create the QR code. Shorten the text or open the link.';
    }
  };
  update();
}

export function renderPhone(root: HTMLElement, v: PhoneView, act: Act) {
  const key = JSON.stringify([v.eventId, v.person?.id]);
  const noteKey = 'network:note:' + key;
  const editor = edits.get(key) ?? {};
  if (v.person) {
    if (!edits.has(key)) editor.note = readTabState(noteKey) ?? undefined;
    edits.set(key, editor);
    if (editor.note === v.note) {
      delete editor.note;
      writeTabState(noteKey, undefined);
    }
    const conference = v.events.find(e => e.id === v.eventId)?.name ?? '';
    const seed = telegramDraft(v.person.name, conference, v.met, contactOpener(v.person));
    if (editor.message === undefined || editor.message === editor.seed) editor.message = seed;
    editor.seed = seed;
  }
  const active = document.activeElement as HTMLInputElement | HTMLTextAreaElement | null;
  const searchMode = v.reviewingTranscript ? 'voice' : 'text';
  const sameSearchMode = root.dataset.searchMode === searchMode;
  root.dataset.searchMode = searchMode;
  const draftIds = sameSearchMode && !v.reviewingTranscript ? ['search-input', 'private-profile', 'refine-input'] : ['private-profile', 'refine-input'];
  const drafts = draftIds.flatMap(id => {
    const input = root.querySelector<HTMLTextAreaElement>('#' + id);
    return input ? [{ id, value: input.value, initial: input.defaultValue }] : [];
  });
  const profileOpen = root.querySelector<HTMLDetailsElement>('#private-profile-panel')?.open ?? false;
  const evidenceWasOpen = root.dataset.evidencePerson === key
    && root.querySelector<HTMLDetailsElement>('#person-evidence')?.open;
  root.dataset.evidencePerson = key;
  const previousIndex = root.querySelector<HTMLDetailsElement>('#contact-index');
  const previousFilter = previousIndex?.querySelector<HTMLInputElement>('#contact-filter')?.value ?? '';
  const sameIndex = root.dataset.contactScope === JSON.stringify([v.eventId, v.mode]);
  root.dataset.contactScope = JSON.stringify([v.eventId, v.mode]);
  const indexScroll = previousIndex?.querySelector('.contact-index-list')?.scrollTop ?? 0;
  const focus = active && root.contains(active) ? active.id : '';
  const activeAction = active?.dataset.action;
  const activeId = active?.dataset.id;
  const selection = focus && (active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement)
    ? [active.selectionStart, active.selectionEnd] : null;
  const panelId = JSON.stringify([key, v.handoff]);
  const newlyOpened = panelId !== lastPanel && v.handoff !== 'none';
  lastPanel = panelId;

  const body = v.loading ? '<p role="status">Loading…</p>'
    : v.error ? `<section class="empty-state"><p role="alert">${escapeHtml(v.error)}</p><button class="secondary-button" data-action="retry">Retry</button></section>`
    : v.mode === 'events' ? conferenceList(v) : removalNotice(v) + (v.agendaOpen ? savedAgenda(v) : contactCard(v));
  root.classList.add('phone-preview-root');
  root.innerHTML = `<main class="phone-shell"><header class="phone-topbar">
    <div class="brand-lockup"><span class="brand-mark" aria-hidden="true">↗</span>NETWORK</div>
    <span class="device-label">${escapeHtml(v.device)}</span></header><section class="phone-content">
    ${v.mode === 'events' ? '' : nav(v)}${resultContext(v)}${panel(v, editor)}${resultSearchStatus(v)}<div class="phone-body">${body}</div>
    </section>
    ${v.demo ? '<footer class="phone-footer">Demo · conferences, attendees, and profiles are fictional</footer>' : ''}</main>`;
  for (const draft of drafts) {
    const input = root.querySelector<HTMLTextAreaElement>('#' + draft.id);
    if (input && input.defaultValue === draft.initial) input.value = draft.value;
  }
  const profilePanel = root.querySelector<HTMLDetailsElement>('#private-profile-panel');
  if (profilePanel) profilePanel.open = profileOpen;
  const evidence = root.querySelector<HTMLDetailsElement>('#person-evidence');
  if (evidence) {
    evidence.open = Boolean(evidenceWasOpen || v.handoff === 'evidence');
    if (v.handoff === 'evidence') evidence.ontoggle = () => {
      if (!evidence.open && root.contains(evidence)) act('close-handoff', v.person?.id);
    };
  }
  const indexPanel = root.querySelector<HTMLDetailsElement>('#contact-index');
  if (indexPanel) {
    wireContactFilter(indexPanel, sameIndex ? previousFilter : '');
    if (sameIndex && previousIndex) indexPanel.open = previousIndex.open;
    const list = indexPanel.querySelector('.contact-index-list');
    if (list && sameIndex) list.scrollTop = indexScroll;
  }
  root.querySelector<HTMLSelectElement>('#conference')?.addEventListener('change', e => act('choose', (e.target as HTMLSelectElement).value));
  const searchInput = root.querySelector<HTMLTextAreaElement>('#search-input');
  if (searchInput && v.reviewingTranscript) searchInput.oninput = () => act('edit-transcript', undefined, searchInput.value);
  root.querySelector<HTMLFormElement>('#search-form')?.addEventListener('submit', e => {
    e.preventDefault();
    if (searchInput?.value.trim() && !v.searchStage) act('search', undefined, searchInput.value);
  });
  const refineInput = root.querySelector<HTMLTextAreaElement>('#refine-input');
  root.querySelector<HTMLFormElement>('#refine-form')?.addEventListener('submit', e => {
    e.preventDefault();
    if (refineInput?.value.trim() && !v.searchStage) act('refine-search', undefined, refineInput.value);
  });
  root.querySelector<HTMLButtonElement>('#save-profile')?.addEventListener('click', () => { const input = root.querySelector<HTMLTextAreaElement>('#private-profile'); if (input) act('profile', undefined, input.value); });
  const actionButtons = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-action]'));
  actionButtons.forEach(button => {
    button.onclick = () => {
      const action = button.dataset.action as Action;
      if (action === 'open-person' && indexPanel) indexPanel.open = false;
      act(action, button.dataset.id ?? v.person?.id);
    };
  });
  const note = root.querySelector<HTMLTextAreaElement>('#note');
  if (note) {
    const discard = root.querySelector<HTMLButtonElement>('#discard-note')!;
    const status = root.querySelector<HTMLElement>('#note-draft-status')!;
    const saveDraft = () => {
      const changed = note.value !== v.note;
      editor.note = changed ? note.value : undefined;
      writeTabState(noteKey, editor.note);
      discard.hidden = !changed;
      status.hidden = !changed;
    };
    note.oninput = saveDraft;
    discard.onclick = () => { note.value = v.note; saveDraft(); note.focus(); };
    root.querySelector<HTMLButtonElement>('#save-note')!.onclick = () => {
      editor.note = note.value.trim();
      writeTabState(noteKey, editor.note === v.note ? undefined : editor.note);
      act('note', v.person!.id, editor.note);
    };
  }
  if (v.handoff === 'telegram' && v.person) wireComposer(root, v, editor, act);
  if (newlyOpened && v.handoff === 'evidence') {
    evidence?.querySelector('summary')?.focus({ preventScroll: true });
    evidence?.scrollIntoView({ block: 'start' });
  } else if (newlyOpened) {
    const input = v.handoff === 'refine' ? '#refine-input' : v.handoff === 'note' ? '#note' : '#message';
    root.querySelector<HTMLElement>(input)?.focus({ preventScroll: true });
    root.querySelector('#handoff')?.scrollIntoView({ block: 'start' });
  } else if (focus) {
    const target = root.querySelector<HTMLElement>('#' + CSS.escape(focus));
    target?.focus({ preventScroll: true });
    if (selection && (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) {
      target.setSelectionRange(selection[0], selection[1]);
    }
  } else if (activeAction) {
    const target = actionButtons.find(button => !button.disabled && button.dataset.action === activeAction && button.dataset.id === activeId);
    const fallback = root.querySelector<HTMLElement>('#contact-title') ?? root.querySelector<HTMLElement>('[data-action="restore-saved"]');
    (activeAction === 'open-person' ? fallback : target ?? fallback)?.focus({ preventScroll: true });
  }
}
