// Modified by the Internet Archive, 2026-12. See README.md.
// The viewer's side of the player: keys, pointer, menu buttons, chapters,
// seeking, tracks and angles. The videos are MediaSources that never get any
// data, so the tests set the time a video is at.

import { afterEach, assert, beforeEach, test, vi } from 'vitest';
import { page } from 'vitest/browser';
import { DvdPlayer } from '../src/player.ts';
import { styleSheet } from '../src/styles.ts';
import '../dvd.css';
import { BUTTONS, RichSource, SET_G1, sidecar, type RichSpec } from './rich-disc.ts';
import { navPack, spuUnit, type ButtonSpec } from './vob.ts';

const players: DvdPlayer[] = [];

beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (this: HTMLMediaElement) {
    Object.defineProperty(this, 'paused', { value: false, configurable: true });
  });
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
    Object.defineProperty(this, 'paused', { value: true, configurable: true });
  });
});

afterEach(() => {
  for (const player of players.splice(0)) player.destroy();
  document.body.replaceChildren();
  vi.useRealTimers();
});

const settle = () => new Promise(resolve => setTimeout(resolve));
const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));

// The picture now wanted, with its first frame there.
function ready(player: DvdPlayer) {
  player.current!.dispatchEvent(new Event('canplay'));
  return player.current!;
}

// Say the video on screen has reached `time`.
function at(video: HTMLVideoElement, time: number) {
  Object.defineProperty(video, 'currentTime', { value: time, writable: true, configurable: true });
}

async function inMenu(spec?: RichSpec) {
  const player = new DvdPlayer(document.body);
  players.push(player);
  await player.open(new RichSource(spec));
  player.start();
  await vi.waitFor(() => assert.ok(player.disc.sets.get('VMGM:0')!.scan?.complete));
  ready(player);
  await settle();
  return player;
}

async function inTitle(spec?: RichSpec, title = 1) {
  const player = await inMenu(spec);
  player.go(() => player.vm.jumpTitle(title));
  ready(player);
  await settle();
  return player;
}

const key = (player: DvdPlayer, name: string, init: KeyboardEventInit = {}, target: Element = player.root) => {
  const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event.defaultPrevented;
};

// The canvas pixel at x, y as [r, g, b, a].
const pixel = (player: DvdPlayer, x: number, y: number) => [...player.ctx.getImageData(x, y, 1, 1).data];

// A click or move at a point of the 720x480 picture.
function point(player: DvdPlayer, type: 'click' | 'mousemove', x: number, y: number) {
  const box = player.canvas.getBoundingClientRect();
  assert.ok(box.width > 0 && box.height > 0);
  player.canvas.dispatchEvent(
    new MouseEvent(type, {
      bubbles: true,
      clientX: box.left + (x * box.width) / player.canvas.width,
      clientY: box.top + (y * box.height) / player.canvas.height,
    }),
  );
}

const items = (player: DvdPlayer, menu: 'audio' | 'subs' | 'angle') => [
  ...player.ui[menu].list.querySelectorAll('button'),
];

// ---- menus and buttons -----------------------------------------------------

test('arrows move between menu buttons, and are kept when there is nowhere to go', async () => {
  const player = await inMenu();
  await frame();
  assert.equal(player.vm.highlightedButton, 1);
  assert.equal(key(player, 'ArrowDown'), true);
  assert.equal(player.vm.highlightedButton, 2);
  key(player, 'ArrowDown');
  assert.equal(player.vm.highlightedButton, 3);
  assert.equal(key(player, 'ArrowDown'), true); // its own neighbour
  assert.equal(player.vm.highlightedButton, 3);
  key(player, 'ArrowUp');
  assert.equal(player.vm.highlightedButton, 2);
});

test('Enter runs the highlighted button', async () => {
  const player = await inMenu();
  assert.equal(key(player, 'Enter'), true);
  assert.equal(player.inTitle, true);
  assert.equal(player.vm.title, 1);
});

test('the highlight is the subpicture in the button colours, else an outline', async () => {
  const player = await inMenu();
  await frame();
  // palette entry 3 is white; the subpicture's lit line is y = 20
  assert.deepEqual(pixel(player, 10, 20), [255, 255, 255, 255]);
  assert.equal(pixel(player, 10, 21)[3], 0);
  player.select(2);
  await frame();
  assert.equal(pixel(player, 10, 20)[3], 0);
  const [r, g, b, a] = pixel(player, 102, 125); // the left side of button 2
  assert.ok(a! > 200 && r! > 240 && g! > 200 && b! < 20, String([r, g, b, a]));
  player.activate(); // flashes in the "action" colour
  player.draw(); // now, while the flash lasts
  assert.ok(pixel(player, 102, 125)[2]! > 240);
});

test('the pointer highlights a button on the way over and runs it on a click', async () => {
  const player = await inMenu();
  await frame();
  point(player, 'mousemove', 350, 125);
  assert.equal(player.vm.highlightedButton, 3);
  assert.equal(player.canvas.style.cursor, 'pointer');
  point(player, 'mousemove', 600, 400);
  assert.equal(player.canvas.style.cursor, '');
  point(player, 'click', 600, 400); // nothing there, and no pausing in a menu
  assert.equal(player.paused, false);
  point(player, 'click', 25, 25);
  assert.equal(player.inTitle, true);
});

test('a button can be preselected, and can act as soon as it is selected', async () => {
  const forced = await inMenu({ forcedSelect: 3 });
  await frame();
  assert.equal(forced.vm.highlightedButton, 3);
  forced.destroy();

  const buttons = [BUTTONS[0]!, { ...BUTTONS[1]!, auto: 1, cmd: BUTTONS[0]!.cmd }, BUTTONS[2]!];
  const player = await inMenu({ buttons });
  await frame();
  player.select(9); // no such button
  assert.equal(player.vm.highlightedButton, 1);
  key(player, 'ArrowDown');
  assert.equal(player.inTitle, true);
});

test('the menu key leaves a title, and Resume goes back to where it was', async () => {
  const player = await inTitle();
  at(player.video!, 4);
  assert.equal(player.ui.resume.hidden, true);
  assert.equal(key(player, 'm'), true);
  ready(player);
  await frame();
  assert.equal(player.vm.inMenu, true);
  assert.equal(player.ui.resume.hidden, false);
  assert.equal(player.ui.time.textContent, '');
  player.ui.resume.click();
  assert.equal(player.inTitle, true);
  assert.equal(player.current!.currentTime, 4);
});

test('a disc with no menu says so', async () => {
  const player = await inTitle();
  player.disc.vmg.menuUnits = [];
  player.ui.menu.click();
  assert.equal(player.note.textContent, 'This disc has no menu.');
  assert.equal(player.inTitle, true);
});

// ---- chapters, seeking and time --------------------------------------------

test('the chapter buttons move by chapter, across VOBs, and on to the next title', async () => {
  const player = await inTitle();
  const first = player.current!;
  await frame();
  assert.equal(player.ui.where.textContent, 'Title 1 · Chapter 1');
  player.ui.next.click();
  assert.notStrictEqual(player.current, first); // chapter 2 is in the second mp4
  assert.equal(player.current!.currentTime, 0);
  ready(player);
  await frame();
  assert.equal(player.ui.where.textContent, 'Title 1 · Chapter 2');
  player.ui.prev.click();
  assert.strictEqual(player.current, first);
  assert.equal(player.step!.pgN, 1);
  player.ui.next.click();
  player.ui.next.click(); // past the last chapter
  assert.equal(player.vm.title, 2);
});

test('the seek bar and the arrow keys move through the whole title', async () => {
  const player = await inTitle();
  await frame();
  const { seek, time } = player.ui;
  assert.equal(seek.max, '20');
  assert.equal(time.textContent, '0:00 / 0:20');
  seek.value = '13';
  seek.dispatchEvent(new Event('input'));
  await frame();
  assert.equal(seek.value, '13'); // left alone while it is being dragged
  assert.equal(time.textContent, '0:13 / 0:20');
  seek.dispatchEvent(new Event('change'));
  assert.equal(player.step!.cellN, 2);
  assert.equal(player.current!.currentTime, 3);
  ready(player);
  assert.equal(player.position(), 13);
  assert.equal(key(player, 'ArrowLeft'), true);
  ready(player);
  assert.equal(player.position(), 3);
  key(player, 'ArrowRight');
  ready(player);
  assert.equal(player.position(), 13);
  player.seek(500); // held short of the end
  assert.equal(player.current!.currentTime, 9.5);
  player.seek(-5);
  ready(player);
  assert.equal(player.position(), 0);
});

test('long titles are timed in hours', async () => {
  const hour = 0x01020340; // 1:02:03
  const player = await inTitle({
    title: { cells: [{ time: hour, cellId: 1 }], programs: [1] },
    titleMp4s: ['VTS_01_1'],
  });
  await frame();
  assert.equal(player.ui.time.textContent, '0:00 / 1:02:03');
});

test('a video reaching the end of a cell moves the disc on', async () => {
  const player = await inTitle();
  const first = player.current!;
  at(first, 9.99);
  first.dispatchEvent(new Event('timeupdate'));
  assert.equal(player.step!.cellN, 2);
  const second = ready(player);
  at(second, 10);
  second.dispatchEvent(new Event('timeupdate'));
  assert.equal(player.step, null);
  assert.include(player.bannerText.textContent, 'The disc has stopped.');
  player.bannerButton.click(); // Play again
  assert.equal(player.vm.inMenu, true);
});

test('a cell that spans two VOBs plays one piece after the other', async () => {
  const player = await inTitle({ title: { cells: [{ time: 0x00001540, cellId: 1 }], programs: [1] } });
  assert.equal(player.segments.length, 2);
  const first = player.current!;
  at(first, 10);
  first.dispatchEvent(new Event('timeupdate'));
  assert.equal(player.segment, 1);
  const second = ready(player);
  assert.notStrictEqual(second, first);
  at(second, 2);
  assert.equal(player.cellTime(), 12);
  player.seek(11);
  assert.equal(player.segment, 1);
  assert.equal(player.current!.currentTime, 1);
});

const stillTitle = (still: number): RichSpec => ({
  title: {
    cells: [
      { time: 0x00001040, cellId: 1, still },
      { time: 0x00001040, cellId: 2 },
    ],
    programs: [1],
  },
});

function reachEnd(player: DvdPlayer) {
  at(player.current!, 9.96);
  player.current!.dispatchEvent(new Event('timeupdate'));
}

test('a timed still holds the last frame, then the disc goes on', async () => {
  const player = await inTitle(stillTitle(2));
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  reachEnd(player);
  assert.ok(player.still);
  assert.equal(player.current!.paused, true);
  await vi.advanceTimersByTimeAsync(1999);
  assert.equal(player.step!.cellN, 1);
  await vi.advanceTimersByTimeAsync(1);
  assert.equal(player.step!.cellN, 2);
});

test('an endless still waits, and there is nothing to pause', async () => {
  const player = await inTitle(stillTitle(255));
  reachEnd(player);
  assert.equal(player.still!.timer, null);
  await frame();
  assert.equal(player.ui.play.disabled, true);
  player.togglePause();
  assert.equal(player.paused, false);
});

test('a pause survives changing chapter', async () => {
  const player = await inTitle();
  assert.equal(key(player, ' '), true);
  player.ui.next.click();
  ready(player);
  await settle();
  assert.equal(player.current!.paused, true);
  player.ui.play.click();
  assert.equal(player.current!.paused, false);
});

// ---- keys that are not the player's ----------------------------------------

test('keys with modifiers, in inputs, or meant for a focused button are left alone', async () => {
  const player = await inTitle();
  for (const init of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }]) {
    assert.equal(key(player, ' ', init), false);
  }
  assert.equal(key(player, 'ArrowRight', {}, player.ui.volume), false);
  assert.equal(key(player, 'Enter', {}, player.ui.next), false);
  assert.equal(key(player, ' ', {}, player.ui.next), false);
  assert.equal(key(player, 'z'), false);
  assert.equal(key(player, 'Enter'), false); // no buttons over this title
  assert.deepEqual([player.paused, player.position()], [false, 0]);
});

// ---- volume and full screen ------------------------------------------------

test('volume and mute apply to the videos and the extra audio', async () => {
  const player = await inTitle();
  player.ui.volume.value = '0.5';
  player.ui.volume.dispatchEvent(new Event('input'));
  assert.deepEqual([player.current!.volume, player.alt.volume], [0.5, 0.5]);
  player.ui.mute.click();
  await frame();
  assert.deepEqual([player.current!.muted, player.alt.muted, player.ui.volume.value], [true, true, '0']);
  assert.equal(player.ui.mute.textContent, '🔇︎');
  player.ui.mute.click();
  await frame();
  assert.deepEqual([player.current!.muted, player.ui.volume.value], [false, '0.5']);
});

test('f and the button ask for full screen, and leave it', async () => {
  const player = await inTitle();
  const request = vi.spyOn(player.root, 'requestFullscreen').mockResolvedValue();
  key(player, 'f');
  player.ui.full.click();
  assert.equal(request.mock.calls.length, 2);
  vi.spyOn(document, 'fullscreenElement', 'get').mockReturnValue(player.root);
  const exit = vi.spyOn(document, 'exitFullscreen').mockResolvedValue();
  key(player, 'f');
  assert.equal(exit.mock.calls.length, 1);
});

// ---- audio tracks ----------------------------------------------------------

test('the audio list names each track and switches to it', async () => {
  const player = await inTitle();
  await frame();
  assert.deepEqual(
    items(player, 'audio').map(b => b.textContent),
    ['English (Dolby Digital 5.1)', 'French (Dolby Digital 2.0)', 'English commentary (Dolby Digital 2.0)'],
  );
  assert.equal(player.ui.audio.button.textContent, 'Audio: English');
  assert.equal(player.current!.muted, false);
  assert.equal(player.alt.getAttribute('src'), null);
  items(player, 'audio')[1]!.click();
  // another track: the video is silenced and the track's own file plays
  assert.equal(player.current!.muted, true);
  assert.ok(player.alt.src.startsWith('blob:'));
  await frame();
  assert.equal(player.ui.audio.button.textContent, 'Audio: French');
  assert.equal(items(player, 'audio')[1]!.getAttribute('aria-checked'), 'true');
  key(player, 'a');
  assert.equal(player.audioTrack!.n, 2);
  key(player, 'a');
  assert.equal(player.audioTrack!.n, 0);
  assert.equal(player.current!.muted, false);
  assert.equal(player.alt.getAttribute('src'), null);
});

test('a track with no file is listed as not available and skipped', async () => {
  const player = await inTitle({ extras: null });
  await frame();
  assert.deepEqual(
    items(player, 'audio').map(b => [b.disabled, b.textContent!.endsWith('(not available)')]),
    [
      [false, false],
      [true, true],
      [true, true],
    ],
  );
  key(player, 'a');
  assert.equal(player.audioTrack!.n, 0);
});

test('an audio file that will not play falls back to another track and says so', async () => {
  const player = await inTitle();
  player.setAudioTrack(1);
  player.alt.dispatchEvent(new Event('error'));
  assert.equal(player.audioTrack!.n, 0);
  assert.equal(
    player.note.textContent,
    'French (Dolby Digital 2.0) could not be played, so this is English (Dolby Digital 5.1).',
  );
  await frame();
  assert.equal(items(player, 'audio')[1]!.disabled, true);
});

test('the extra audio follows the video', async () => {
  const player = await inTitle();
  player.setAudioTrack(1);
  const video = player.current!;
  const { alt } = player;
  at(video, 5);
  Object.defineProperty(video, 'readyState', { value: 4, configurable: true });
  Object.defineProperty(alt, 'currentTime', { value: 0, writable: true, configurable: true });
  player.syncAudio();
  assert.equal(alt.currentTime, 5);
  assert.equal(alt.paused, false);
  alt.currentTime = 6; // a little ahead: wait for the video
  player.syncAudio();
  assert.deepEqual([alt.currentTime, alt.paused], [6, true]);
  alt.currentTime = 5;
  video.pause();
  player.syncAudio();
  assert.equal(alt.paused, true);
});

test('audio that is refused falls back, but an interrupted play does not', async () => {
  const player = await inTitle();
  player.setAudioTrack(1);
  const video = player.current!;
  Object.defineProperty(video, 'paused', { value: false, configurable: true });
  Object.defineProperty(video, 'readyState', { value: 4, configurable: true });
  const failed = vi.spyOn(player, 'audioFailed');
  const play = vi.spyOn(player.alt, 'play').mockRejectedValue(new DOMException('', 'AbortError'));
  player.syncAudio();
  await settle();
  assert.equal(failed.mock.calls.length, 0);
  play.mockRejectedValue(new DOMException('', 'NotSupportedError'));
  player.syncAudio();
  await settle();
  assert.equal(player.audioTrack!.n, 0);
});

// ---- subtitles -------------------------------------------------------------

test('subtitles are picked from the list or with s, and drawn when due', async () => {
  const player = await inTitle();
  await vi.waitFor(() => assert.ok(player.subs));
  await frame();
  assert.deepEqual(
    items(player, 'subs').map(b => b.textContent),
    ['Off', 'English', 'French'],
  );
  assert.equal(player.ui.subs.button.textContent, 'Subtitles: Off');
  items(player, 'subs')[2]!.click();
  assert.equal(player.vm.subtitleTrack, 1);
  await vi.waitFor(() => assert.ok(player.subs));
  await frame();
  assert.equal(player.ui.subs.button.textContent, 'Subtitles: French');
  assert.equal(player.subtitleAt(), null); // not yet
  at(player.video!, 2);
  await frame();
  assert.equal(pixel(player, 10, 20)[3], 255);
  at(player.video!, 30); // long after it ran out
  await frame();
  assert.equal(pixel(player, 10, 20)[3], 0);
  key(player, 's');
  assert.equal(player.vm.subtitleTrack, null); // French is the last: off
  key(player, 's');
  assert.equal(player.vm.subtitleTrack, 0);
  key(player, 's');
  assert.equal(player.vm.subtitleTrack, 1);
});

test('with subtitles off only forced ones show', async () => {
  const unit = spuUnit();
  const forced = await inTitle({ subtitles: sidecar([0x20, 0, unit]) });
  await vi.waitFor(() => assert.ok(forced.subs));
  at(forced.video!, 1);
  assert.ok(forced.subtitleAt());
  forced.destroy();

  const plain = unit.map((byte, i) => (i === 12 && byte === 0 ? 0xff : byte));
  plain.splice(12, 1); // drop the "forced display" command
  plain[1] = plain.length;
  const player = await inTitle({ subtitles: sidecar([0x20, 0, plain]) });
  await vi.waitFor(() => assert.ok(player.subs));
  at(player.video!, 1);
  assert.equal(player.subtitleAt(), null);
  player.setSubtitleTrack(0);
  await vi.waitFor(() => assert.ok(player.subs));
  assert.ok(player.subtitleAt());
});

test('a subtitle file that cannot be had is a warning, and the title plays on', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const player = await inTitle({ subtitles: new Uint8Array(8) });
  await vi.waitFor(() => assert.deepEqual(player.subs, []));
  assert.equal(warn.mock.calls.length, 1);
  assert.equal(player.inTitle, true);
});

// ---- angles ----------------------------------------------------------------

test('the angle list and c change camera at the same moment', async () => {
  const player = await inTitle({}, 2);
  await frame();
  assert.equal(player.ui.angle.wrap.hidden, true);
  player.seek(14); // 4 s into the scene
  ready(player);
  await frame();
  assert.equal(player.ui.angle.wrap.hidden, false);
  assert.equal(player.ui.angle.button.textContent, 'Angle: 1/2');
  assert.equal(player.ui.seek.max, '30'); // the scene counts once
  items(player, 'angle')[1]!.click();
  assert.equal(player.step!.cellN, 3);
  ready(player);
  assert.equal(player.position(), 14);
  key(player, 'c');
  assert.equal(player.step!.cellN, 2);
  player.setAngle(9); // no such angle
  player.setAngle(1); // the one on screen
  assert.equal(player.step!.cellN, 2);
});

// ---- popups ----------------------------------------------------------------

test('a popup opens on its choice, is walked with arrows and closes with Escape', async () => {
  const player = await inTitle();
  await frame();
  const { subs, audio } = player.ui;
  subs.button.click();
  assert.equal(subs.button.getAttribute('aria-expanded'), 'true');
  const list = items(player, 'subs');
  assert.strictEqual(document.activeElement, list[0]);
  key(player, 'ArrowUp', {}, list[0]!);
  assert.strictEqual(document.activeElement, list[2]);
  assert.equal(key(player, 'x', {}, list[2]!), false);
  key(player, 'Escape', {}, list[2]!);
  assert.equal(subs.list.hidden, true);
  assert.strictEqual(document.activeElement, subs.button);
  subs.button.click();
  audio.button.click(); // one at a time
  assert.deepEqual([subs.list.hidden, audio.list.hidden], [true, false]);
  audio.button.click();
  assert.equal(audio.list.hidden, true);
});

// ---- missing video ---------------------------------------------------------

test('a menu with no mp4 loops into the first title, with a notice', async () => {
  const player = new DvdPlayer(document.body);
  players.push(player);
  await player.open(new RichSource({ menuMp4: false }));
  player.start();
  assert.equal(player.inTitle, true);
  assert.include(player.note.textContent, 'first title is playing');
});

test('a disc with no mp4s at all says what is missing', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const player = new DvdPlayer(document.body);
  players.push(player);
  // the title starts over when it ends, so there is nowhere the disc can get to
  await player.open(new RichSource({ menuMp4: false, titleMp4s: [], title: { post: ['2001000000000009'] } }));
  player.start();
  assert.include(player.bannerText.textContent, 'no streaming mp4s');
});

// ---- buttons over a title --------------------------------------------------

// A nav file for the first cell of the title, with these buttons.
const titleNav = (buttons: ButtonSpec[]) => navPack({ startPtm: 0, endPtm: 900000, vobId: 1, cellId: 1, buttons });

test('over a title, a lone button leaves the arrows to seek, and a click beside it pauses', async () => {
  const lone = { ...BUTTONS[0]!, up: 1, down: 1, left: 1, right: 1, cmd: SET_G1 };
  const player = await inTitle({ nav: titleNav([lone]) });
  await vi.waitFor(() => assert.ok(player.buttons()));
  point(player, 'click', 600, 400);
  assert.equal(player.paused, true);
  at(player.video!, 5);
  key(player, 'ArrowRight');
  assert.equal(player.step!.cellN, 2);
  assert.equal(player.current!.currentTime, 5); // 15 s in: 5 into the second mp4
});

test('over a title, an arrow goes to another button rather than seeking', async () => {
  const player = await inTitle({ nav: titleNav(BUTTONS) });
  await vi.waitFor(() => assert.ok(player.buttons()));
  key(player, 'ArrowDown');
  assert.equal(player.vm.highlightedButton, 2);
  assert.deepEqual([player.step!.cellN, player.position()], [1, 0]);
});

test('a paused menu plays again when a button goes nowhere', async () => {
  const player = await inMenu();
  player.togglePause();
  assert.equal(player.current!.paused, true);
  player.select(2); // only sets a register
  player.activate();
  await settle();
  assert.equal(player.vm.gprm[1], 7);
  assert.deepEqual([player.paused, player.current!.paused], [false, false]);
});

test('a button that goes nowhere after autoplay was refused clears the Play message', async () => {
  vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValueOnce(new DOMException('no', 'NotAllowedError'));
  const player = await inMenu();
  assert.equal(player.paused, true);
  player.select(2);
  player.activate();
  await settle();
  assert.deepEqual([player.paused, player.current!.paused, player.banner.hidden], [false, false, true]);
});

test('a menu’s popup stays inside a player of any width, its long labels wrapping', async () => {
  const player = await inTitle();
  // a narrow player on a wide page, in a shadow root
  const width = window.innerWidth;
  const height = window.innerHeight;
  await page.viewport(1280, 900);
  const host = document.body.appendChild(document.createElement('div'));
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.adoptedStyleSheets = [styleSheet()];
  shadow.append(player.root);
  player.root.style.marginTop = '300px';

  const menus = [...player.root.querySelectorAll<HTMLElement>('.dvd-menu:not([hidden])')];
  assert.ok(menus.length >= 2);
  const long = 'English director’s commentary with the whole production team (AC-3 5.1 surround)';
  for (const menu of menus) menu.querySelector('.dvd-popup button')!.textContent = long;

  for (let size = 240; size <= 1200; size += 20) {
    player.root.style.width = `${size}px`;
    const outer = player.root.getBoundingClientRect();
    for (const menu of menus) {
      menu.querySelector('button')!.click();
      const popup = menu.querySelector<HTMLElement>('.dvd-popup')!;
      const box = popup.getBoundingClientRect();
      const where = `${menu.textContent!.slice(0, 20)} at ${size}px`;
      assert.ok(box.width > 0 && box.left >= outer.left && box.right <= outer.right, where);
      assert.ok(box.top >= outer.top && box.bottom <= outer.bottom, where);
      assert.ok(popup.scrollWidth <= popup.clientWidth, where);
      menu.querySelector('button')!.click();
    }
  }

  // an open popup follows the player as it narrows
  player.root.style.width = '900px';
  menus[0].querySelector('button')!.click();
  player.root.style.width = '240px';
  const popup = menus[0].querySelector<HTMLElement>('.dvd-popup')!;
  await vi.waitFor(() => {
    const outer = player.root.getBoundingClientRect();
    const box = popup.getBoundingClientRect();
    assert.ok(box.left >= outer.left && box.right <= outer.right);
  });
  await page.viewport(width, height);
});
