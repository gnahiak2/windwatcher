import type { Command } from './types.js';

/**
 * Parses a command string into a Command object.
 * Ignores case and extra spaces.
 * Empty text is 'check'.
 * 'daily 9:00' normalizes to '09:00'.
 * Invalid times (24:00, 09:60) and trailing words are 'help'.
 */
export function parseCommand(text: string): Command {
  const trimmed = text.trim().toLowerCase();
  
  if (trimmed === '') {
    return { kind: 'check' };
  }
  
  // Split on whitespace, filter empty parts
  const parts = trimmed.split(/\s+/).filter(Boolean);
  
  if (parts.length === 0) {
    return { kind: 'check' };
  }
  
  const first = parts[0];
  
  // Single-word commands
  if (first === 'check') {
    if (parts.length > 1) return { kind: 'help' };
    return { kind: 'check' };
  }
  
  if (first === 'share') {
    if (parts.length > 1) return { kind: 'help' };
    return { kind: 'share' };
  }
  
  if (first === 'help') {
    if (parts.length > 1) return { kind: 'help' };
    return { kind: 'help' };
  }
  
  if (first === 'daily') {
    // daily alone -> daily-show
    if (parts.length === 1) {
      return { kind: 'daily-show' };
    }
    
    // daily off -> daily-off
    if (parts.length === 2 && parts[1] === 'off') {
      return { kind: 'daily-off' };
    }
    
    // daily <time> -> daily-set
    if (parts.length === 2) {
      const time = normalizeTime(parts[1]);
      if (time === null) {
        return { kind: 'help' };
      }
      return { kind: 'daily-set', time };
    }
    
    // Trailing words -> help
    return { kind: 'help' };
  }

  if (first === 'on') {
    if (parts.length === 1) {
      return { kind: 'daily-pick' };
    }

    if (parts.length === 2) {
      const time = normalizeTime(parts[1]);
      if (time === null) {
        return { kind: 'help' };
      }
      return { kind: 'daily-set', time };
    }

    return { kind: 'help' };
  }

  if (first === 'off') {
    if (parts.length > 1) {
      return { kind: 'help' };
    }
    return { kind: 'daily-off' };
  }
  
  return { kind: 'help' };
}

/**
 * Normalizes a time string to HH:MM format.
 * Returns null if invalid.
 * Valid: 9:00 -> 09:00, 09:00 -> 09:00
 * Invalid: 24:00, 09:60, 9:0, 9am, etc.
 */
function normalizeTime(time: string): string | null {
  // Must match H:MM or HH:MM format
  const match = time.match(/^(\d{1,2}):(\d{2})$/);
  if (!match) {
    return null;
  }
  
  const hour = parseInt(match[1], 10);
  const minute = parseInt(match[2], 10);
  
  // Validate ranges
  if (hour < 0 || hour > 23) {
    return null;
  }
  if (minute < 0 || minute > 59) {
    return null;
  }
  
  // Normalize to HH:MM
  const hh = String(hour).padStart(2, '0');
  const mm = String(minute).padStart(2, '0');
  return `${hh}:${mm}`;
}
