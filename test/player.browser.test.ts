// Modified by the Internet Archive, 2026-12. See README.md.
// The player in a real browser. The videos are MediaSources that never get
// any data, so nothing decodes; play() is stubbed to succeed.

import { afterEach, assert, beforeEach, test, vi } from 'vitest';
import { HttpError } from '../src/errors.ts';
import { Disc } from '../src/disc.ts';
import { DvdPlayer, type DvdPlayerEventDetails } from '../src/player.ts';
import { EXIT, FakeSource, type DiscSpec } from './disc-fixture.ts';

const EVENTS: (keyof DvdPlayerEventDetails)[] = [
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
const players: DvdPlayer[] = [];

beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async () => {});
});

afterEach(() => {
  for (const player of players.splice(0)) player.destroy();
  document.body.replaceChildren();
  vi.useRealTimers();
});

const source = (spec?: DiscSpec) => new FakeSource(spec, () => URL.createObjectURL(new MediaSource()));
const tick = () => new Promise(resolve => setTimeout(resolve));

function make(container: HTMLElement | ShadowRoot = document.body) {
  const player = new DvdPlayer(container);
  players.push(player);
  const events: string[] = [];
  for (const type of EVENTS) player.addEventListener(type, () => events.push(type));
  return { player, events };
}

async function started(spec?: DiscSpec, container?: HTMLElement | ShadowRoot) {
  const made = make(container);
  const fake = source(spec);
  await made.player.open(fake);
  made.player.start();
  await tick();
  return { ...made, fake };
}

const toTitle = async (player: DvdPlayer) => {
  player.go(() => player.vm.jumpTitle(1));
  await tick();
};

test('events follow the disc, once each', async () => {
  const { player, events } = await started({ post: EXIT });
  assert.deepEqual(events.splice(0), ['ready', 'menuopen', 'play']);
  player.go(() => player.vm.cellEnded()); // the menu loops
  await tick();
  assert.deepEqual(events.splice(0), []);
  await toTitle(player);
  assert.deepEqual(events.splice(0), ['menuclose', 'titlechange']);
  player.go(() => player.vm.cellEnded()); // the next cell of the title
  await tick();
  assert.deepEqual(events.splice(0), []);
  player.togglePause();
  player.togglePause();
  await tick();
  assert.deepEqual(events.splice(0), ['pause', 'play']);
  player.go(() => player.vm.cellEnded());
  assert.deepEqual(events.splice(0), ['pause', 'stop']);
});

test('the details of menuopen, titlechange and notice', async () => {
  const { player } = make();
  const seen: unknown[] = [];
  player.addEventListener('menuopen', e => seen.push(e.detail.domain));
  player.addEventListener('titlechange', e => seen.push(e.detail.title));
  player.addEventListener('notice', e => seen.push(e.detail.message));
  await player.open(source());
  player.start();
  await toTitle(player);
  player.notice('hello');
  assert.deepEqual(seen, ['VMGM', 1, 'hello']);
});

test('refused autoplay is not a play', async () => {
  vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValue(new DOMException('no', 'NotAllowedError'));
  const { events } = await started();
  assert.deepEqual(events, ['ready', 'menuopen']);
});

test('a still frame pauses and its end plays on', async () => {
  const { player, events } = await started({ still: 1 });
  await toTitle(player);
  events.length = 0;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  player.hold(1);
  assert.deepEqual(events.splice(0), ['pause']);
  await vi.advanceTimersByTimeAsync(1000);
  assert.deepEqual(events, ['play']);
});

test('load and video failures are error events carrying the Error', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const { player, events } = make();
  const errors: Error[] = [];
  player.addEventListener('error', e => errors.push(e.detail.error));
  const failure = new HttpError(404, 'Not Found', 'u');
  const broken = source();
  broken.readFile = () => Promise.reject(failure);
  await player.open(broken);
  assert.strictEqual(errors[0], failure);
  await player.open(source());
  player.start();
  document.querySelector('video')!.dispatchEvent(new Event('error'));
  assert.match(errors[1].message, /^Could not play blob:/);
  assert.deepEqual(events, ['error', 'ready', 'menuopen', 'menuclose', 'error']);
});

test('destroy() stops everything and can be repeated', async () => {
  const documentListener = vi.spyOn(document, 'addEventListener');
  const { player, events, fake } = await started({ still: 30 });
  await toTitle(player);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  player.hold(30);
  player.notice('a note');
  player.activate();
  const videos = [...document.querySelectorAll('video')];
  const disc = player.disc;
  events.length = 0;

  const frames = vi.spyOn(window, 'requestAnimationFrame');
  player.destroy();
  player.destroy();
  frames.mockClear();

  assert.equal(vi.getTimerCount(), 0);
  assert.equal(document.body.childElementCount, 0);
  assert.equal(videos.length, 2);
  for (const video of videos) assert.equal(video.getAttribute('src'), null);
  const [, , options] = documentListener.mock.calls.find(([type]) => type === 'click')!;
  assert.equal((options as AddEventListenerOptions).signal!.aborted, true);
  assert.equal(disc.signal.aborted, true);
  await vi.waitFor(() => assert.deepEqual(fake.cancelled, ['VIDEO_TS.VOB']));
  for (const video of videos) video.dispatchEvent(new Event('error'));
  player.start();
  player.message('again');
  player.notice('again');
  player.fail(new Error('again'));
  player.togglePause();
  await vi.advanceTimersByTimeAsync(60000);
  vi.useRealTimers();
  await tick();
  assert.equal(frames.mock.calls.length, 0);
  assert.deepEqual(events, []);
});

test('a listener can destroy the player', async () => {
  const { player, events } = make();
  player.addEventListener('menuopen', () => player.destroy());
  await player.open(source());
  player.start();
  await tick();
  assert.deepEqual(events, ['ready', 'menuopen']);
});

// A source whose first file arrives when told to, whatever the signal says.
function slow() {
  const fake = source();
  const read = fake.readFile.bind(fake);
  let release!: () => void;
  const gate = new Promise<void>(resolve => (release = resolve));
  fake.readFile = async (name, signal) => {
    await gate;
    return read(name, signal);
  };
  return { fake, release };
}

test('destroy() while loading: the disc arriving later changes nothing', async () => {
  const { player, events } = make();
  const { fake, release } = slow();
  const opening = player.open(fake);
  player.destroy();
  release();
  await opening;
  await tick();
  assert.deepEqual(events, []);
  assert.equal(document.body.childElementCount, 0);
});

test('load() after destroy() destroys the disc it is given', async () => {
  const { player } = make();
  const disc = await Disc.open(source());
  player.destroy();
  player.load(disc);
  assert.equal(disc.signal.aborted, true);
});

test('a later open() wins over a slower earlier one', async () => {
  const { player, events } = make();
  const { fake, release } = slow();
  const first = player.open(fake);
  const second = source();
  await player.open(second);
  release();
  await first;
  assert.strictEqual(player.disc.source, second);
  assert.deepEqual(events, ['ready']);
});

test("a second disc releases the first one's videos and scans", async () => {
  const { player, events, fake } = await started();
  const first = player.disc;
  const videos = [...document.querySelectorAll('video')];
  events.length = 0;
  await player.open(source());
  assert.deepEqual(events, ['pause', 'menuclose', 'ready']);
  assert.equal(first.signal.aborted, true);
  for (const video of videos) assert.equal(video.getAttribute('src'), null);
  assert.equal(document.querySelectorAll('video').length, 0);
  await vi.waitFor(() => assert.deepEqual(fake.cancelled, ['VIDEO_TS.VOB']));
});

test("subtitles are fetched with the source's fetch, under the disc's signal", async () => {
  const { player, fake } = await started();
  const fetched = vi.spyOn(fake, 'fetch');
  await toTitle(player);
  assert.equal(fetched.mock.calls[0][0], 'https://example.org/VTS_01_1.spu.bin');
  assert.strictEqual(fetched.mock.calls[0][1]!.signal, player.disc.signal);
});

test('popups work inside a shadow root', async () => {
  const host = document.body.appendChild(document.createElement('div'));
  const shadow = host.attachShadow({ mode: 'open' });
  const { player } = await started(undefined, shadow);
  await toTitle(player);
  player.ui.audio.button.click();
  assert.equal(player.ui.audio.list.hidden, false);
  const [first, second] = player.ui.audio.list.querySelectorAll('button');
  assert.strictEqual(shadow.activeElement, first);
  const down = () => new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true });
  first.dispatchEvent(down());
  assert.strictEqual(shadow.activeElement, second);
  second.dispatchEvent(down());
  assert.strictEqual(shadow.activeElement, first);
  document.body.click();
  assert.equal(player.ui.audio.list.hidden, true);
});

test('create() loads the source into a player', async () => {
  const player = await DvdPlayer.create(document.body, source());
  players.push(player);
  assert.equal(document.querySelector('.dvd-message p')!.textContent, 'A disc');
});

test('playing again from outside the player is a play', async () => {
  const { player, events } = await started();
  const video = document.querySelector('video')!;
  player.togglePause();
  events.length = 0;
  video.dispatchEvent(new Event('playing')); // left over from before the pause
  assert.deepEqual(events, []);
  Object.defineProperty(video, 'paused', { value: false });
  video.dispatchEvent(new Event('playing'));
  assert.deepEqual(events, ['play']);
  assert.equal(player.paused, false);
});

test('a listener can destroy the player or load another disc while one is being replaced', async () => {
  const destroyed = await started();
  const unused = await Disc.open(source());
  destroyed.player.addEventListener('pause', () => destroyed.player.destroy());
  destroyed.player.load(unused);
  assert.equal(unused.signal.aborted, true);
  assert.equal(document.body.childElementCount, 0);

  const replaced = await started();
  const [outer, inner] = [await Disc.open(source()), await Disc.open(source())];
  replaced.player.addEventListener('pause', () => replaced.player.load(inner), { once: true });
  replaced.player.load(outer);
  assert.strictEqual(replaced.player.disc, inner);
  assert.equal(outer.signal.aborted, true);
  assert.equal(inner.signal.aborted, false);
});

test('a listener can open a disc while another is being loaded', async () => {
  const { player, events } = await started();
  const outer = await Disc.open(source());
  const next = source();
  let opening: Promise<void> | undefined;
  player.addEventListener('pause', () => (opening = player.open(next)), { once: true });
  events.length = 0;
  player.load(outer);
  assert.equal(outer.signal.aborted, true);
  await opening;
  assert.strictEqual(player.disc.source, next);
  assert.equal(events.filter(type => type === 'ready').length, 1);
});

test('a disc restarted as it stops is neither closed nor stopped', async () => {
  const { player, events } = await started({ post: EXIT });
  await toTitle(player);
  events.length = 0;
  player.addEventListener('pause', () => player.start(), { once: true });
  player.go(() => player.vm.jumpCell(2));
  player.go(() => player.vm.cellEnded());
  await tick();
  assert.deepEqual(events, ['pause', 'menuopen', 'play']);
});

test('an exception while drawing a frame does not stop the next one', async () => {
  const frames: FrameRequestCallback[] = [];
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => frames.push(callback));
  const { player } = make();
  vi.spyOn(player, 'draw').mockImplementation(() => {
    throw new Error('bad frame');
  });
  assert.throws(() => frames[0](0), /bad frame/);
  assert.equal(frames.length, 2);
});

test('a subtitle that cannot be decoded is skipped, and is tried once', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { player } = await started();
  await toTitle(player);
  await vi.waitFor(() => assert.ok(player.subs));
  player.subs = [{ time: 0, data: new Uint8Array(1) }];
  player.video = player.current;
  player.incoming = null;
  assert.equal(player.subtitleAt(), null);
  assert.equal(player.subtitleAt(), null);
  assert.equal(warn.mock.calls.length, 1);
});

test('only the last few decoded subtitles are kept', async () => {
  const { player } = await started();
  await toTitle(player);
  await vi.waitFor(() => assert.ok(player.subs));
  player.video = player.current;
  player.incoming = null;
  player.subStream = { id: 0x20, forcedOnly: false };
  // 2x2 pixels, shown from the start
  const unit = () => ({
    time: 0,
    data: Uint8Array.from([0, 24, 0, 4, 0, 0, 0, 4, 5, 0, 0, 1, 0, 0, 1, 6, 0, 4, 0, 4, 1, 255, 0, 0]),
  });
  const units = Array.from({ length: 6 }, unit);
  const picture = (n: number) => {
    player.subs = [units[n]];
    return (player.subtitleAt() as { spu: object }).spu;
  };
  const first = picture(0);
  assert.strictEqual(picture(0), first);
  for (let n = 1; n < 6; n++) picture(n);
  assert.notStrictEqual(picture(0), first);
});
