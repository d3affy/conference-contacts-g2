import {
  CreateStartUpPageContainer, ImageContainerProperty, ImageRawDataUpdate, ImageRawDataUpdateResult, ListContainerProperty, ListItemContainerProperty,
  OsEventTypeList as Gesture, RebuildPageContainer, StartUpPageCreateResult,
  TextContainerProperty, type EvenAppBridge, type List_ItemEvent,
} from '@evenrealities/even_hub_sdk';
import { getTextWidth, pxTruncate } from '@evenrealities/pretext';
import type { Act, PhoneView } from './view';
import { createVoiceCapture } from './voice';
import { lensTextPages } from './glasses-navigation.ts';
import { attendanceLabel, contactEvidence, contactOpener, criterionLabel, meetingPlace } from './contact-context';
import { cardArtwork, cardArtSize, microphoneSize, renderCardArtwork, renderMicrophone, socialLabels } from './hud-card-art';

type Screen = 'card' | 'actions' | 'notes' | 'about' | 'people-list';
type HudFrame = {
  page: CreateStartUpPageContainer;
  art?: {
    key: string;
    bounds: { xPosition: number; yPosition: number; width: number; height: number; zOrderIndex?: number };
    render: () => Promise<Uint8Array | undefined>;
  };
  graphicPage?: (image: ImageContainerProperty) => CreateStartUpPageContainer;
};

const brightness = { primary: 4, secondary: 2, muted: 0 } as const;
const transcribing = 'Transcribing…';

// Conservatively fit text to the glasses font, including wide CJK glyphs.
function hudCopy(value: string, width: number, rows = 1) {
  const capacity = Math.floor(width / 12);
  const chars = Array.from(value.replace(/\s+/g, ' ').trim());
  const measure = (char: string) => /[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\p{Extended_Pictographic}]/u.test(char) ? 2 : 1;
  const lines: string[] = [];
  for (let row = 0; row < rows && chars.length; row++) {
    let count = 0, units = 0, space = 0;
    while (count < chars.length && units + measure(chars[count]) <= capacity) {
      if (chars[count] === ' ') space = count;
      units += measure(chars[count++]);
    }
    if (count === chars.length) { lines.push(chars.join('')); break; }
    if (row === rows - 1) { lines.push(chars.slice(0, count - 1).join('').trimEnd() + '…'); break; }
    if (space) count = space;
    lines.push(chars.splice(0, count).join('').trim());
    if (chars[0] === ' ') chars.shift();
  }
  return lines.join('\n');
}

function eventChoiceLabel(choice: PhoneView['searchChoices'][number]) {
  const compact = choice.detail.replace(/([A-Za-z]{3} \d{1,2}), (20\d{2})/, (_date, day: string, year: string) =>
    choice.name.includes(year) ? day : day + ' ’' + year.slice(2));
  const detail = hudCopy(compact, 312);
  return [hudCopy(choice.name, 528 - (detail.length ? (detail.length + 3) * 12 : 0)), detail].filter(Boolean).join(' · ');
}

function homeRows(view: PhoneView) {
  const rows = view.events.map(event => {
    const suffix = event.savedCount ? ` · ${event.savedCount} saved` : '';
    return { id: event.id, label: hudCopy(event.name, 528 - suffix.length * 12) + suffix };
  });
  if (view.canResumeSearch) rows.unshift({ id: '', label: 'Resume search' });
  if (view.beforehi) rows.unshift({id:'__beforehi',label:'BeforeHi · Chat, Saved & Upcoming'});
  return rows;
}

function line(id: number, y: number, height: number, content: string, options: Partial<TextContainerProperty> = {}) {
  return new TextContainerProperty({
    containerID: id, containerName: 'line' + id, xPosition: 12, yPosition: y,
    width: 552, height, content, textColor: brightness.primary, isEventCapture: 0, ...options,
  });
}

function locationBox(label: string) {
  const paddingLength = 6;
  const borderWidth = 1;
  const horizontalInset = 2 * (paddingLength + borderWidth) + 2;
  const content = pxTruncate(label.replace(/\s+/gu, ' ').trim(), 211 - horizontalInset);
  const width = getTextWidth(content) + horizontalInset;
  return line(5, 42, 47, content, {
    xPosition: 565 - width, width, paddingLength, borderWidth, borderColor: 5, borderRadius: 8, textColor: brightness.secondary,
  });
}

function listPage(title: string, labels: string[], hint: string, preview = '', homeVoiceHint = false): HudFrame {
  const top = homeVoiceHint ? 82 : preview ? 137 : 44;
  const list = new ListContainerProperty({
    containerID: 2, containerName: 'choices', xPosition: 12, yPosition: top,
    width: 552, height: 242-top, isEventCapture: 1,
    itemContainer: new ListItemContainerProperty({
      itemCount: labels.length, itemWidth: 540, itemName: labels, isItemSelectBorderEn: 1,
    }),
  });
  const titleLine = line(1, 4, 39, hudCopy(title, 552));
  const footer = line(3, 247, 37, pxTruncate(hint, 552), { textColor: brightness.secondary });
  if (homeVoiceHint) {
    const voiceHintPage = (image?: ImageContainerProperty) => {
      const textX = image ? 44 : 12;
      return new CreateStartUpPageContainer({
        containerTotalNum: image ? 5 : 4, listObject: [list],
        textObject: [titleLine, line(4, 43, 32, preview, { xPosition: textX, width: 564 - textX }), footer],
        ...(image ? { imageObject: [image] } : {}),
      });
    };
    return { page: voiceHintPage(), graphicPage: voiceHintPage, art: {
      key: 'home-microphone', render: renderMicrophone,
      bounds: { xPosition: 12, yPosition: 45, width: microphoneSize, height: microphoneSize },
    } };
  }
  const lines = [titleLine, ...(preview ? [line(4, 43, 93, preview)] : []), footer];
  return { page: new CreateStartUpPageContainer({ containerTotalNum: lines.length + 1, listObject: [list], textObject: lines }) };
}

function textPage(lines: TextContainerProperty[]): HudFrame {
  return { page: new CreateStartUpPageContainer({ containerTotalNum: lines.length, textObject: lines }) };
}

function actions(view: PhoneView) {
  return [
    ...(view.beforehi?[{id:'shared-brief',label:'Open Brief & meeting status'},{id:'shared-notes',label:'Personal notes'},
      ...(!view.saved?[{id:'save-contact',label:'Save directory contact'}]:[])]:[
      {id:'meet',label:view.met?'Unmark as met':'Mark as met'},{id:'notes',label:'Add a note'}]),
    ...(view.person?.socials.telegram || (!view.demo && view.events.some(e=>e.id===view.eventId && e.shareUrl)) ? [{ id: 'telegram', label: 'Telegram draft' }] : []),
    ...(view.people?.length > 1 ? [{ id: 'browse', label: view.mode === 'saved' ? 'Browse saved contacts'
      : view.demo ? 'Browse attendees' : view.results?.mode === 'browse' ? 'Browse profiles' : 'Browse matches' }] : []),
    ...(view.savedAgenda?.groups.length ? [{ id: 'agenda', label: 'Saved agenda' }] : []),
    { id: 'about', label: 'Event context' },
    ...(view.saved ? [{ id: 'unsave', label: 'Remove from saved' }] : []),
    ...(view.undoRemoval ? [{ id: 'restore', label: 'Undo last removal' }] : []),
    ...(view.results ? [view.results.mode === 'browse'
      ? { id: 'back-to-matches', label: 'Back to matches' }
      : { id: 'refine', label: 'Edit goal on phone' }] : []),
  ];
}

const notes = ['Write a note on your phone', "I'll send the demo after our meeting.", "Let's schedule a call."];

const peoplePerPage = 5;
function contactPageRows(contacts: { id: string; label: string }[], requestedPage: number) {
  const pageIndex = Math.min(requestedPage, Math.max(0, Math.ceil(contacts.length / peoplePerPage) - 1));
  const offset = pageIndex * peoplePerPage;
  const rows: { id: string; page?: number; label: string }[] = contacts.slice(offset, offset + peoplePerPage);
  if (pageIndex > 0) rows.push({ id: '', label: 'Previous contacts', page: pageIndex - 1 });
  if (offset + peoplePerPage < contacts.length) rows.push({ id: '', label: 'More contacts', page: pageIndex + 1 });
  return rows;
}
function peopleRows(view: PhoneView, pageIndex: number) {
  return contactPageRows(view.people.map((person, index) => ({
    id: person.id,
    label: hudCopy(`${index + 1}. ${person.name}${person.met ? ' · Met' : person.saved ? ' · Saved' : ''}`, 528),
  })), pageIndex);
}
function agendaRows(view: PhoneView, pageIndex: number) {
  return contactPageRows((view.savedAgenda?.groups ?? []).flatMap(group => group.contacts.map(person => ({
    id: person.id,
    label: hudCopy(group.time + ' · ' + person.name, 528),
  }))), pageIndex);
}

function selectedIndex(list: List_ItemEvent | undefined, labels: string[]) {
  const index = list?.currentSelectItemIndex;
  const name = list?.currentSelectItemName;
  if (index !== undefined && index >= 0 && index < labels.length && (!name || labels[index] === name)) return index;
  if (name) return labels.indexOf(name);
  return index === undefined ? 0 : -1;
}

function pageFor(view: PhoneView, screen: Screen, peoplePage = 0): HudFrame {
  const beforehi=view.beforehi;
  if(beforehi?.active) {
    if(!beforehi.busy&&!beforehi.error&&!beforehi.voice&&beforehi.rows.length) return listPage(beforehi.title,
      beforehi.rows.map(row=>hudCopy(row.label,520)),beforehi.badge||beforehi.hint||'Tap to select · Hold to speak · Double-tap back',
      beforehi.homeVoiceHint ? beforehi.info : lensTextPages(beforehi.info)[0], beforehi.homeVoiceHint);
    const status = beforehi.busy || beforehi.voice || beforehi.error || beforehi.pairing?.code;
    const copy = !status && beforehi.info.includes('\n')
      ? lensTextPages(beforehi.info)[0]
      : hudCopy(status || beforehi.info, 552, 3);
    const hint=beforehi.error?'Tap to reload · Double-tap to go back':
      beforehi.badge||beforehi.hint||'Hold to speak · Double-tap to go back';
    return textPage([line(1,15,48,hudCopy(beforehi.title,550),{isEventCapture:1}),
      line(2,74,118,copy),line(3,225,52,hudCopy(hint,550,2),{textColor:brightness.secondary})]);
  }
  if (view.loading || view.error) {
    return textPage([line(1, 42, 90, view.error ? view.error + '\nTap to try again' : 'Loading…', { isEventCapture: 1 })]);
  }
  if (view.mode !== 'events' && (view.searchStage || view.searchError)) {
    return textPage([
      line(1, 12, 42, 'Conference search', { isEventCapture: 1 }),
      line(2, 66, 114, hudCopy(view.searchStage || view.searchError, 552, 3)),
      line(3, 219, 59, view.searchStage ? 'Double-tap to cancel'
        : view.canResumeSearch ? 'Tap to resume · Double-tap to go back' : 'Tap to go back', { textColor: brightness.secondary }),
    ]);
  }
  if (view.mode === 'events') {
    if (!view.demo) {
      if (view.searchChoices.length) return listPage(
        view.searchError ? 'Tap the event again to retry' : view.searchStage,
        view.searchChoices.map(eventChoiceLabel), 'Tap to confirm · Double-tap to cancel',
      );
      if (view.searchStage || view.voiceStatus || view.reviewingTranscript || view.searchError) {
        const copy = view.reviewingTranscript ? view.transcript || 'Enter your request on the phone.'
          : view.searchStage || view.voiceStatus || view.searchError;
        const hint = view.reviewingTranscript ? 'Tap to search · Edit on phone'
          : view.searchStage ? 'Double-tap to cancel'
          : view.canResumeSearch ? 'Tap to resume search' : 'Hold to speak · Type on phone';
        return textPage([
          line(1, 12, 40, view.reviewingTranscript ? 'Review your request' : 'Conference search', { isEventCapture: 1 }),
          line(2, 62, 126, hudCopy(copy, 552, 3)),
          line(3, 210, 70, hint + (view.searchError || view.voiceStatus ? '\nDouble-tap for conferences' : ''), { textColor: brightness.secondary }),
        ]);
      }
      if (!view.events.length && !view.canResumeSearch && !view.beforehi) return textPage([line(1,18,52,'Find people at an event',{isEventCapture:1}),line(2,85,120,'Hold to say the event and who you want to meet. Release to finish.'),line(3,223,56,'Or paste a Luma link on your phone',{textColor:brightness.secondary})]);
    }
    const rows = homeRows(view);
    return rows.length
      ? listPage(view.events.length ? 'Choose a conference' : 'Conference search', rows.map(row => row.label), view.demo?'Swipe to browse · Tap to open':'Tap to open · Hold for voice search')
      : textPage([line(1, 55, 80, 'No conferences available', { isEventCapture: 1 })]);
  }
  if (view.agendaOpen) {
    const rows = agendaRows(view, peoplePage);
    const unscheduled = view.savedAgenda?.unscheduled ?? 0;
    return rows.length
      ? listPage(unscheduled ? `Saved agenda · ${unscheduled} without time` : 'Saved agenda · Local time',
        rows.map(row => row.label), 'Tap a name · Double-tap to go back')
      : textPage([
        line(1, 25, 44, 'Saved agenda', { isEventCapture: 1 }),
        line(2, 94, 75, 'No clear program times for saved contacts.'),
        line(3, 231, 45, 'Double-tap to go back', { textColor: brightness.secondary }),
      ]);
  }
  const p = view.person;
  const doubleTapHint = view.mode === 'saved'
    ? (view.demo ? 'Double-tap for all attendees' : view.results?.mode === 'browse' ? 'Double-tap for public profiles' : 'Double-tap for your matches')
    : 'Double-tap for saved contacts';
  if (!p && view.mode === 'people' && !view.demo) {
    const roster = view.results?.rosterSize;
    const canBrowse = view.results?.mode === 'match' && Boolean(roster);
    const hint = canBrowse ? 'Tap to browse public profiles'
      : roster === 0 ? 'Tap to choose another event'
      : view.handoff === 'refine' ? 'Edit the goal on your phone' : 'Tap to edit the goal on your phone';
    return textPage([
      line(1, 34, 49, roster === 0 ? 'No public profiles found' : 'No matches for this goal', { isEventCapture: 1 }),
      ...(canBrowse ? [line(2, 102, 45, `${roster} public profiles at this event`)] : []),
      line(3, 193, 82, hint + '\n' + doubleTapHint, { textColor: brightness.secondary }),
    ]);
  }
  if (!p) return textPage([
    line(1, 40, 90, view.mode === 'saved' ? 'No saved contacts here yet' : view.demo ? 'No attendees yet' : 'No matches for this goal', { isEventCapture: 1 }),
    ...(view.mode === 'saved' ? [line(3, 120, 66, view.undoRemoval
      ? view.undoRemoval.pending ? 'Restoring contact…' : view.undoRemoval.error || 'Tap to undo the last removal'
      : "Tap once on an attendee's card to save their contact.", { textColor: brightness.secondary })] : []),
    line(2, 205, 76, doubleTapHint + '\nPress and hold to choose a conference', { textColor: brightness.muted }),
  ]);
  if (screen === 'actions') return listPage(p.name, actions(view).map(a => a.label), 'Tap to select · Double-tap to go back');
  if (screen === 'notes') return listPage('Note · ' + p.name, notes, 'Tap to select · Double-tap to go back');
  if (screen === 'people-list') {
    const title = view.mode === 'saved' ? 'Saved contacts' : view.demo ? 'All attendees'
      : view.results?.mode === 'browse' ? 'Public profiles' : 'Your matches';
    return listPage(title, peopleRows(view, peoplePage).map(row => row.label), 'Tap a name · Double-tap to go back');
  }
  const conference = view.events.find(event => event.id === view.eventId);
  const place = meetingPlace(p, conference);
  const attendance = attendanceLabel(p);
  if (screen === 'about') {
    const { reason, primary, more } = contactEvidence(p);
    const context = [attendance, place?.value].filter(Boolean).join(' · ');
    const timePrefix = p.place + ' · ';
    const excerpt = place && place.value !== p.place && reason.startsWith(timePrefix)
      ? reason.slice(timePrefix.length) : reason;
    const hasEvidence = Boolean(reason || more.length);
    const fit = view.goalMatch;
    const supported = fit?.supported.length ? hudCopy('Supported: ' + fit.supported.map(criterionLabel).join(' · '), 552) : '';
    const unconfirmed = fit?.unconfirmed.length ? hudCopy('Unconfirmed: ' + fit.unconfirmed.map(criterionLabel).join(' · '), 552) : '';
    return textPage([
      line(1, 6, 34, hudCopy(p.name, 552), { isEventCapture: 1 }),
      ...(context ? [line(2, 42, 32, hudCopy(context, 552), { textColor: brightness.secondary })] : []),
      ...(supported ? [line(6, 77, 31, supported)] : []),
      ...(unconfirmed ? [line(7, supported ? 106 : 77, 31, unconfirmed, { textColor: brightness.secondary })] : []),
      ...(excerpt ? [line(3, fit ? 139 : 78, fit ? 58 : 87,
        [primary?.label && hudCopy(primary.label, 552), hudCopy(excerpt, 552, fit ? 1 : 2)].filter(Boolean).join('\n'))] : []),
      ...(view.note ? [line(4, fit ? 198 : 171, fit ? 31 : 56,
        fit ? hudCopy('Note: ' + view.note, 552) : 'Your note\n' + hudCopy(view.note, 552),
        { textColor: brightness.secondary })] : []),
      line(5, 230, 58, hasEvidence
        ? (view.handoff === 'evidence' ? 'Sources open on your phone' : 'Tap for sources on your phone') + '\nDouble-tap to go back'
        : 'Tap to go back', { textColor: brightness.muted }),
    ]);
  }
  const art = cardArtwork(p);
  const socials = art.socials.map(social => socialLabels[social]);
  const section = view.mode === 'saved' ? 'Saved contacts' : view.results?.mode === 'browse' ? 'Public profiles' : conference?.name ?? '';
  const removal = view.undoRemoval;
  const removalStatus = removal?.id === p.id ? 'Removed from saved contacts'
    : removal && view.mode === 'saved' ? removal.error || 'Removed · Undo in contact actions' : '';
  const status = view.savingContact ? 'Saving…' : view.handoff === 'telegram' ? 'Telegram draft on your phone'
    : view.handoff === 'note' ? 'Edit your note on your phone'
    : view.handoff === 'evidence' ? 'Sources open on your phone'
    : view.handoff === 'refine' ? 'Edit the goal on your phone'
    : view.notice || removalStatus;
  const counter = `${view.position} / ${view.total}`;
  const counterWidth = Math.max(72, counter.length * 12);
  const identity = [p.role, p.company].filter(Boolean).join(' at ');
  const location = place?.value || attendance;
  const identityWidth = location ? 326 : 548;
  const tapHint = view.beforehi?'Tap for Brief & contact actions':!view.saved ? 'Tap to save contact'
    : status ? 'Tap for contact actions' : view.met ? 'Met · Tap for contact actions' : 'Saved · Tap for contact actions';
  const opener = hudCopy(contactOpener(p), 548, 2);
  const browseHint = view.mode === 'people' && view.results?.mode === 'browse';
  const footerHint = tapHint + '\n' + (browseHint ? 'Hold for matches · Double-tap for saved' : doubleTapHint);
  const base = textPage([
    line(1, 2, 34, hudCopy(section, 540 - counterWidth), { xPosition: 14, width: 540 - counterWidth, textColor: brightness.secondary, isEventCapture: 1 }),
    line(2, 2, 34, counter, { xPosition: 562 - counterWidth, width: counterWidth, textColor: brightness.secondary }),
    line(3, 42, 85, [hudCopy(p.name, identityWidth), hudCopy(identity, identityWidth, 2)].filter(Boolean).join('\n'), { xPosition: 14, width: identityWidth }),
    ...(socials.length ? [line(4, 125, 27, socials.join(' · '), { xPosition: 14, textColor: brightness.muted })] : []),
    ...(location ? [locationBox(location)] : []),
    line(6, 146, 59, opener, { xPosition: 14, width: 548 }),
    ...(status ? [line(7, 200, 30, hudCopy(status, 548), { xPosition: 14 })] : []),
    line(8, 230, 58, footerHint, { xPosition: 14, textColor: brightness.muted }),
  ]);
  return { ...base, art: {
    key: JSON.stringify(art), render: () => renderCardArtwork(art),
    bounds: { xPosition: 14, yPosition: 36, zOrderIndex: 1, ...cardArtSize },
  }, graphicPage: image => {
    const lines = (base.page.textObject ?? []).filter(text => text.containerID !== 4).map((text, index) => {
      const layer = { zOrderIndex: index + 2 };
      if (text.containerID === 3) return line(3, 82, 52, hudCopy(identity, identityWidth, 2), {
        xPosition: 14, width: identityWidth, ...layer,
      });
      if (text.containerID === 6) return new TextContainerProperty({ ...text, yPosition: 153, ...layer });
      if (text.containerID === 7) return new TextContainerProperty({ ...text, yPosition: 205, ...layer });
      return new TextContainerProperty({ ...text, ...layer });
    });
    return new CreateStartUpPageContainer({ containerTotalNum: lines.length + 1, textObject: lines, imageObject: [image] });
  } };
}

export async function connectHud(bridge: EvenAppBridge, getView: () => PhoneView, act: Act, onStatus: (status: string) => void, transcribe?: (audio:ArrayBuffer)=>Promise<string>) {
  let screen: Screen = 'card';
  let peoplePage = 0;
  let showingAgenda = Boolean(getView().agendaOpen);
  let owner = '';
  const currentOwner = (v: PhoneView) => JSON.stringify([v.eventId, v.mode, v.person?.id, Boolean(v.agendaOpen)]);
  const firstFrame = pageFor(getView(), screen);
  const firstPage = firstFrame.page;
  const startup = await bridge.createStartUpPageContainer(firstPage);
  if (startup !== StartUpPageCreateResult.success) {
    // The simulator can retain our native page across a WebView reload.
    const restored = startup === StartUpPageCreateResult.invalid
      && await bridge.rebuildPageContainer(new RebuildPageContainer(firstPage));
    if (!restored) throw new Error('G2 page creation failed: ' + startup);
  }
  onStatus('Even G2 connected');
  let lastPage = firstFrame.art ? '' : JSON.stringify(firstPage);
  let busy = false;
  let pending = false;
  let requestedFrame = 0;
  let imageSequence = 0;
  const artworkCache = new Map<string, Uint8Array>();
  async function imageBytes(art: NonNullable<HudFrame['art']>) {
    const key = art.key;
    const bytes = artworkCache.get(key) ?? await art.render().catch(() => undefined);
    if (bytes) {
      artworkCache.delete(key);
      artworkCache.set(key, bytes);
      if (artworkCache.size > 12) artworkCache.delete(artworkCache.keys().next().value!);
    }
    return bytes;
  }
  async function redraw() {
    ++requestedFrame;
    pending = true;
    if (busy) return;
    busy = true;
    try {
      while (pending) {
        pending = false;
        const view = getView();
        if (!view.beforehi?.active && view.mode!=='events' && capture.isActive()) cancelVoice();
        if (Boolean(view.agendaOpen) !== showingAgenda) {
          showingAgenda = Boolean(view.agendaOpen);
          if (showingAgenda) peoplePage = 0;
        }
        if (owner !== currentOwner(view)) screen = 'card';
        owner = currentOwner(view);
        const frame = pageFor(view, screen, peoplePage);
        const signature = JSON.stringify(frame.page) + (frame.art?.key ?? '');
        if (signature === lastPage) continue; // Preserve native list focus on unrelated phone edits.
        const revision = requestedFrame;
        const pixels = frame.art && typeof bridge.updateImageRawData === 'function' ? await imageBytes(frame.art) : undefined;
        if (revision !== requestedFrame) continue;
        if (pixels && frame.art && frame.graphicPage) {
          // A previous upload must never share the new page's image slot.
          const id = 20 + (++imageSequence % 1000);
          const name = 'heading' + id;
          const image = new ImageContainerProperty({
            containerID: id, containerName: name, ...frame.art.bounds,
          });
          if (await bridge.rebuildPageContainer(new RebuildPageContainer(frame.graphicPage(image)))) {
            lastPage = '';
            if (revision !== requestedFrame) continue;
            const result = await bridge.updateImageRawData(new ImageRawDataUpdate({ containerID: id, containerName: name, imageData: pixels }))
              .catch(() => ImageRawDataUpdateResult.sendFailed);
            if (result === ImageRawDataUpdateResult.success) {
              lastPage = signature;
              continue;
            }
            if (revision !== requestedFrame) continue;
          }
        }
        if (await bridge.rebuildPageContainer(new RebuildPageContainer(frame.page))) lastPage = signature;
        else onStatus("Couldn't update the glasses display");
      }
    } catch { onStatus("Couldn't reach the glasses"); }
    finally { busy = false; }
  }
  function open(next: Screen) { owner = currentOwner(getView()); screen = next; void redraw(); }

  let voiceSequence=0;
  const capture=createVoiceCapture(bridge,text=>act(getView().beforehi?.active?'bh-voice':'voice',undefined,text),audio=>{
    const seq=++voiceSequence;
    const beforehi=Boolean(getView().beforehi?.active);
    const isCurrent = () => seq === voiceSequence && (beforehi?getView().beforehi?.voice===transcribing:
      getView().mode === 'events' && getView().voiceStatus === transcribing);
    if(!transcribe) {new Uint8Array(audio).fill(0);return;}
    void transcribe(audio).then(text=>{
      if (isCurrent()) act(beforehi?'bh-question':'transcript',undefined,text);
    }).catch(()=>{if (isCurrent()) act(beforehi?'bh-voice':'voice',undefined,'Transcription unavailable. Type or hold to retry.');})
      .finally(()=>new Uint8Array(audio).fill(0));
  });
  function cancelVoice(){
    ++voiceSequence;
    if (getView().voiceStatus === transcribing) act('dismiss-voice');
    if (getView().beforehi?.voice) act('bh-voice',undefined,'');
    void capture.finish(true);
  }
  globalThis.window?.addEventListener('pagehide',cancelVoice);
  globalThis.document?.addEventListener('visibilitychange',()=>{if (document.hidden) cancelVoice();});
  bridge.onEvenHubEvent(event => {
    if (event.audioEvent) {capture.append(event.audioEvent.audioPcm); return;}
    const input = event.listEvent ?? event.textEvent ?? event.sysEvent;
    if (!input) return;
    const view = getView();
    const gesture = input.eventType ?? Gesture.CLICK_EVENT;
    if ([Gesture.FOREGROUND_EXIT_EVENT,Gesture.SYSTEM_EXIT_EVENT,Gesture.ABNORMAL_EXIT_EVENT].includes(gesture)) {cancelVoice();return;}
    if(view.beforehi?.active) {
      const bh=view.beforehi;
      if(gesture===Gesture.FOREGROUND_ENTER_EVENT) {lastPage='';void redraw();return;}
      if(capture.isActive()) {
        if(gesture===Gesture.CLICK_EVENT||gesture===Gesture.LONG_PRESS_RELEASE_EVENT) void capture.finish();
        if(gesture===Gesture.DOUBLE_CLICK_EVENT) cancelVoice();
        return;
      }
      if(gesture===Gesture.DOUBLE_CLICK_EVENT) {cancelVoice();act('bh-back');return;}
      if(gesture===Gesture.LONG_PRESS_EVENT&&!bh.busy&&transcribe) {++voiceSequence;capture.start();return;}
      if(gesture===Gesture.CLICK_EVENT&&!bh.busy) {
        if(bh.error){act('bh-select','retry-screen');return;}
        if(bh.voice)return;
        if(!event.listEvent)return;
        const row=bh.rows[selectedIndex(event.listEvent,bh.rows.map(item=>hudCopy(item.label,520)))];
        if(row) act('bh-select',row.id);
      }
      return;
    }
    if (!view.demo && view.mode==='events') {
      if (capture.isActive()) {
        if (gesture===Gesture.CLICK_EVENT || gesture===Gesture.LONG_PRESS_RELEASE_EVENT) void capture.finish();
        if (gesture===Gesture.DOUBLE_CLICK_EVENT) cancelVoice();
        return;
      }
      if (gesture===Gesture.LONG_PRESS_RELEASE_EVENT) return;
      if (gesture===Gesture.LONG_PRESS_EVENT && !view.searchStage && transcribe) {
        ++voiceSequence;act('transcript',undefined,'');capture.start();return;
      }
      if (gesture===Gesture.DOUBLE_CLICK_EVENT && (view.voiceStatus || view.reviewingTranscript || view.searchStage || view.searchError)) {
        cancelVoice();
        act(view.searchStage ? 'cancel-search' : view.searchError ? 'dismiss-search' : 'dismiss-voice');
        return;
      }
      if (view.searchChoices.length && gesture===Gesture.CLICK_EVENT) {
        const choice = view.searchChoices[selectedIndex(event.listEvent, view.searchChoices.map(eventChoiceLabel))];
        if (choice) act('choose-search',choice.id);
        return;
      }
      if (view.reviewingTranscript && gesture===Gesture.CLICK_EVENT && view.transcript.trim()) {act('search',undefined,view.transcript);return;}
      if (view.searchError && view.canResumeSearch && gesture === Gesture.CLICK_EVENT) { act('resume-search'); return; }
      if (view.reviewingTranscript || view.voiceStatus || view.searchStage || view.searchError) return;
    }
    if (gesture === Gesture.FOREGROUND_ENTER_EVENT) { lastPage = ''; void redraw(); return; }
    if (gesture === Gesture.LONG_PRESS_RELEASE_EVENT) {
      screen = 'card';
      act(view.mode === 'people' && view.results?.mode === 'browse' ? 'back-to-matches' : 'events');
      return;
    }
    if (view.loading) return;
    if (view.error) { if (gesture === Gesture.CLICK_EVENT) act('retry'); return; }
    if (view.mode !== 'events' && (view.searchStage || view.searchError)) {
      if (view.searchStage && gesture === Gesture.DOUBLE_CLICK_EVENT) act('cancel-search');
      if (!view.searchStage && gesture === Gesture.CLICK_EVENT) act(view.canResumeSearch ? 'resume-search' : 'dismiss-search');
      if (!view.searchStage && gesture === Gesture.DOUBLE_CLICK_EVENT) act('dismiss-search');
      return;
    }

    if (view.agendaOpen || screen === 'people-list') {
      if (gesture === Gesture.DOUBLE_CLICK_EVENT) {
        if (view.agendaOpen) act('close-agenda');
        else open('actions');
        return;
      }
      if (gesture !== Gesture.CLICK_EVENT || !event.listEvent) return;
      const rows = view.agendaOpen ? agendaRows(view, peoplePage) : peopleRows(view, peoplePage);
      const row = rows[selectedIndex(event.listEvent, rows.map(item => item.label))];
      if (!row) return;
      if (row.page !== undefined) {
        peoplePage = row.page;
        void redraw();
      } else {
        if (!view.agendaOpen) open('card');
        act('open-person', row.id);
      }
      return;
    }
    if (view.mode === 'events' || screen === 'actions' || screen === 'notes') {
      if (gesture === Gesture.DOUBLE_CLICK_EVENT) { open(screen === 'notes' ? 'actions' : 'card'); return; }
      const list = event.listEvent;
      if (!list || gesture !== Gesture.CLICK_EVENT) return;
      const events = view.mode === 'events' ? homeRows(view) : [];
      const labels = view.mode === 'events' ? events.map(row => row.label) : screen === 'notes' ? notes : actions(view).map(a => a.label);
      const index = selectedIndex(list, labels);
      if (index < 0 || index >= labels.length) return;
      if (view.mode === 'events') {
        const row = events[index];
        if (row.id==='__beforehi') act('bh-open');
        else if (row.id) act('choose', row.id);
        else act('resume-search');
        return;
      }
      const id = view.person?.id;
      if (!id) return;
      if (screen === 'notes') {
        open('card');
        if (index === 0) act('edit-note', id);
        else {
          const note = view.note.split('\n').includes(notes[index]) ? view.note : [view.note, notes[index]].filter(Boolean).join('\n');
          act('note', id, note);
        }
        return;
      }
      switch (actions(view)[index].id) {
        case 'shared-brief': open('card'); act('bh-person',id,view.eventId); break;
        case 'shared-notes': open('card'); act('bh-person-notes',id,view.eventId); break;
        case 'save-contact': open('card'); act('save',id); break;
        case 'meet': open('card'); act(view.met ? 'unmeet' : 'meet', id); break;
        case 'notes': open('notes'); break;
        case 'telegram': open('card'); act('telegram', id); break;
        case 'browse': peoplePage = Math.floor((view.position - 1) / peoplePerPage); open('people-list'); break;
        case 'agenda': act('agenda'); break;
        case 'about': open('about'); break;
        case 'unsave': open('card'); act('unsave', id); break;
        case 'restore': open('card'); act('restore-saved', view.undoRemoval?.id); break;
        case 'refine': open('card'); act('refine'); break;
        case 'back-to-matches': open('card'); act('back-to-matches'); break;
      }
      return;
    }
    if (screen === 'about') {
      if (gesture === Gesture.DOUBLE_CLICK_EVENT) open('actions');
      if (gesture === Gesture.CLICK_EVENT && view.person) {
        const { reason, more } = contactEvidence(view.person);
        if (reason || more.length) act('evidence', view.person.id);
        else open('actions');
      }
      return;
    }
    switch (gesture) {
      case Gesture.SCROLL_TOP_EVENT: act('prev'); break;
      case Gesture.SCROLL_BOTTOM_EVENT: act('next'); break;
      case Gesture.CLICK_EVENT:
        if (!view.person && view.mode === 'people' && !view.demo) {
          act(view.results?.rosterSize === 0 ? 'events' : view.results?.mode === 'match' && view.results.rosterSize > 0 ? 'browse-public' : 'refine');
        } else if (!view.person && view.mode === 'saved' && view.undoRemoval) {
          act('restore-saved', view.undoRemoval.id);
        } else if (view.person && !view.savingContact) {
          if (view.beforehi || view.saved) open('actions');
          else act('save', view.person.id);
        }
        break;
      case Gesture.DOUBLE_CLICK_EVENT: act(view.mode === 'saved' ? 'people' : 'saved'); break;
    }
  });
  return redraw;
}
