// Modified by the Internet Archive, 2026-12. See README.md.
// The player's stylesheet as a module, for a host that puts the player in a
// shadow root, which a page's stylesheets don't reach. The text is dvd.css,
// inlined by the build. Importing this touches no DOM.

/// <reference types="vite/client" />
import text from '../dvd.css?inline';

export const cssText: string = text;

let sheet: CSSStyleSheet | undefined;

// A constructed stylesheet of it, for `adoptedStyleSheets`. Every call returns
// the same one.
export function styleSheet(): CSSStyleSheet {
  if (!sheet) {
    sheet = new CSSStyleSheet();
    sheet.replaceSync(cssText);
  }
  return sheet;
}
