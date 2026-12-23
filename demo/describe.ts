import type { DvdPlayerEventDetails } from '@internetarchive/dvd.js';

// A player event's detail as a line of the event log.
export function describeDetail(detail: DvdPlayerEventDetails[keyof DvdPlayerEventDetails]) {
  if (!detail) return '';
  if ('disc' in detail) return detail.disc.source.title;
  if ('title' in detail) return `title ${detail.title}`;
  if ('domain' in detail) return detail.domain;
  if ('message' in detail) return detail.message;
  return detail.error.message;
}
