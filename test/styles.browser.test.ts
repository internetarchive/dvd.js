// Modified by the Internet Archive, 2026-12. See README.md.
// A player in a shadow root, styled by the stylesheet module.

import { afterEach, assert, expect, test, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { DvdPlayer } from '../src/player.ts';
import { cssText, styleSheet } from '../src/styles.ts';

afterEach(async () => {
  if (document.fullscreenElement) await document.exitFullscreen();
  document.body.replaceChildren();
});

function mount() {
  const host = document.body.appendChild(document.createElement('div'));
  const root = host.attachShadow({ mode: 'open' });
  root.adoptedStyleSheets = [styleSheet()];
  const player = new DvdPlayer(root);
  return { host, player, box: root.querySelector<HTMLElement>('.dvd-player')! };
}

test('cssText is the whole stylesheet, shared as one CSSStyleSheet', () => {
  expect(cssText).toContain('.dvd-player:fullscreen');
  expect(cssText).toContain('@media (max-width: 640px)');
  assert.equal(styleSheet(), styleSheet());
});

test('styles the player inside the shadow root and nothing outside it', () => {
  const { player, box } = mount();
  const outside = document.body.appendChild(document.createElement('div'));
  outside.className = 'dvd-player';
  assert.equal(getComputedStyle(box).display, 'flex');
  assert.equal(getComputedStyle(box).backgroundColor, 'rgb(0, 0, 0)');
  assert.equal(getComputedStyle(outside).display, 'block');
  player.destroy();
});

test('the full screen button and rules work inside the shadow root', async () => {
  const { host, player, box } = mount();
  const button = box.querySelector<HTMLButtonElement>('[aria-label="Full screen"]')!;
  await userEvent.click(button);
  await vi.waitFor(() => assert.equal(document.fullscreenElement, host));
  assert.ok(box.matches(':fullscreen'));
  assert.equal(getComputedStyle(box).justifyContent, 'center');
  await userEvent.click(button);
  await vi.waitFor(() => assert.equal(document.fullscreenElement, null));
  player.destroy();
});
