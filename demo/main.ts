// Modified by the Internet Archive, 2026-12. See README.md.
// A host page for the player, written against the package's public API alone.

import { DvdPlayer, UrlSource, type DvdPlayerEventMap } from '@internetarchive/dvd.js';
import '@internetarchive/dvd.js/dvd.css';
import { describeDetail } from './describe.ts';
import { itemSource } from './metadata.ts';
import { itemQuery, parseParams, withDebug, type DiscParams } from './params.ts';

const EVENTS: (keyof DvdPlayerEventMap)[] = [
  'ready',
  'play',
  'pause',
  'titlechange',
  'menuopen',
  'menuclose',
  'stop',
  'notice',
  'error',
];
const LOG_LINES = 200;

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const container = byId('player');
const heading = byId('title');
const status = byId('status');
const help = byId('help');
const events = byId('events');
const log = byId<HTMLOListElement>('log');
const form = byId<HTMLFormElement>('form');

// The disc on show: its player, and the requests still being made for it.
let shown: { player: DvdPlayer; request: AbortController } | null = null;

function record(name: string, text = '') {
  const line = document.createElement('li');
  const time = document.createElement('time');
  time.textContent = new Date().toLocaleTimeString([], { hour12: false });
  const type = document.createElement('b');
  type.textContent = name;
  line.append(time, ' ', type, ' ', text);
  log.append(line);
  while (log.children.length > LOG_LINES) log.firstElementChild!.remove();
  log.scrollTop = log.scrollHeight;
}

function setStatus(text: string) {
  status.textContent = text;
  status.hidden = !text;
}

function setHeading(title: string | null, link: string | null = null) {
  document.title = title ? `${title} · dvd.js` : 'dvd.js';
  heading.textContent = title ? `${title} ` : 'dvd.js';
  if (!link) return;
  const small = document.createElement('small');
  const anchor = document.createElement('a');
  anchor.href = link;
  anchor.textContent = 'archive.org item';
  small.append(anchor);
  heading.append(small);
}

function close() {
  if (!shown) return;
  shown.request.abort();
  shown.player.destroy();
  shown = null;
  record('destroy()');
}

async function open(disc: DiscParams, debug: boolean) {
  const player = new DvdPlayer(container, { debug });
  for (const type of EVENTS) {
    player.addEventListener(type, event => record(type, describeDetail(event.detail)));
  }
  const request = new AbortController();
  shown = { player, request };
  try {
    let source;
    if (disc.kind === 'url') {
      source = new UrlSource(disc.videoTs, disc.mp4Dir);
    } else {
      setStatus('Loading metadata…');
      source = await itemSource(disc, (url, init) => fetch(url, init), request.signal);
      if (request.signal.aborted) return;
      record('metadata', disc.identifier);
    }
    setStatus('');
    setHeading(source.title, source.link);
    await player.open(source); // failures are 'error' events
  } catch (err) {
    if (request.signal.aborted) return;
    const message = err instanceof Error ? err.message : String(err);
    close();
    setStatus(message);
    record('error', message);
  }
}

// Show what the address asks for, in place of whatever is on show.
function show() {
  const { disc, debug } = parseParams(location.search);
  close();
  setStatus('');
  setHeading(null);
  help.hidden = events.hidden = !disc;
  if (disc) void open(disc, debug);
}

function navigate(query: string) {
  history.pushState(null, '', query);
  show();
  window.scrollTo(0, 0);
}

document.addEventListener('click', event => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const link = event.target instanceof Element ? event.target.closest('a') : null;
  const href = link?.getAttribute('href');
  if (!href?.startsWith('?')) return;
  event.preventDefault();
  navigate(withDebug(href, parseParams(location.search).debug));
});

form.addEventListener('submit', event => {
  event.preventDefault();
  const data = new FormData(form);
  const field = (name: string) => String(data.get(name) ?? '');
  const fields = { item: field('item'), iso: field('iso'), mp4item: field('mp4item') };
  if (fields.item.trim()) navigate(itemQuery(fields, parseParams(location.search).debug));
});

window.addEventListener('popstate', show);
show();
