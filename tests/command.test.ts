import { describe, it, expect } from 'bun:test';
import { parseCommand } from '../src/command.js';

describe('parseCommand', () => {
  // Empty/whitespace -> check
  it('empty string is check', () => {
    expect(parseCommand('')).toEqual({ kind: 'check' });
  });

  it('whitespace only is check', () => {
    expect(parseCommand('   ')).toEqual({ kind: 'check' });
  });

  // Basic commands (case insensitive)
  it('check command', () => {
    expect(parseCommand('check')).toEqual({ kind: 'check' });
  });

  it('CHECK uppercase', () => {
    expect(parseCommand('CHECK')).toEqual({ kind: 'check' });
  });

  it('share command', () => {
    expect(parseCommand('share')).toEqual({ kind: 'share' });
  });

  it('SHARE uppercase', () => {
    expect(parseCommand('SHARE')).toEqual({ kind: 'share' });
  });

  it('help command', () => {
    expect(parseCommand('help')).toEqual({ kind: 'help' });
  });

  it('HELP uppercase', () => {
    expect(parseCommand('HELP')).toEqual({ kind: 'help' });
  });

  // Daily commands
  it('daily-show', () => {
    expect(parseCommand('daily')).toEqual({ kind: 'daily-show' });
  });

  it('DAILY uppercase', () => {
    expect(parseCommand('DAILY')).toEqual({ kind: 'daily-show' });
  });

  it('daily-off', () => {
    expect(parseCommand('daily off')).toEqual({ kind: 'daily-off' });
  });

  it('DAILY OFF uppercase', () => {
    expect(parseCommand('DAILY OFF')).toEqual({ kind: 'daily-off' });
  });

  it('daily-set with time', () => {
    expect(parseCommand('daily 09:00')).toEqual({ kind: 'daily-set', time: '09:00' });
  });

  it('daily-set with single-digit hour normalizes to 09:00', () => {
    expect(parseCommand('daily 9:00')).toEqual({ kind: 'daily-set', time: '09:00' });
  });

  it('daily-set with extra spaces', () => {
    expect(parseCommand('  daily   09:00  ')).toEqual({ kind: 'daily-set', time: '09:00' });
  });

  // On/off commands
  it('on is daily-pick', () => {
    expect(parseCommand('on')).toEqual({ kind: 'daily-pick' });
  });

  it('ON uppercase is daily-pick', () => {
    expect(parseCommand('ON')).toEqual({ kind: 'daily-pick' });
  });

  it('on with extra spaces is daily-pick', () => {
    expect(parseCommand('  on  ')).toEqual({ kind: 'daily-pick' });
  });

  it('on 09:00 is daily-set', () => {
    expect(parseCommand('on 09:00')).toEqual({ kind: 'daily-set', time: '09:00' });
  });

  it('on 9:00 normalizes to 09:00', () => {
    expect(parseCommand('on 9:00')).toEqual({ kind: 'daily-set', time: '09:00' });
  });

  it('ON 9:00 uppercase normalizes to 09:00', () => {
    expect(parseCommand('ON 9:00')).toEqual({ kind: 'daily-set', time: '09:00' });
  });

  it('on with extra spaces around time', () => {
    expect(parseCommand('  on   09:00  ')).toEqual({ kind: 'daily-set', time: '09:00' });
  });

  it('on with invalid time is help', () => {
    expect(parseCommand('on 24:00')).toEqual({ kind: 'help' });
  });

  it('on with invalid minute is help', () => {
    expect(parseCommand('on 09:60')).toEqual({ kind: 'help' });
  });

  it('on with malformed time is help', () => {
    expect(parseCommand('on 9am')).toEqual({ kind: 'help' });
  });

  it('on with trailing words is help', () => {
    expect(parseCommand('on 09:00 extra')).toEqual({ kind: 'help' });
  });

  it('on with trailing words after bare on is help', () => {
    expect(parseCommand('on now')).toEqual({ kind: 'help' });
  });

  it('off is daily-off', () => {
    expect(parseCommand('off')).toEqual({ kind: 'daily-off' });
  });

  it('OFF uppercase is daily-off', () => {
    expect(parseCommand('OFF')).toEqual({ kind: 'daily-off' });
  });

  it('off with extra spaces is daily-off', () => {
    expect(parseCommand('  off  ')).toEqual({ kind: 'daily-off' });
  });

  it('off with trailing words is help', () => {
    expect(parseCommand('off now')).toEqual({ kind: 'help' });
  });

  // Invalid times -> help
  it('invalid time 24:00 is help', () => {
    expect(parseCommand('daily 24:00')).toEqual({ kind: 'help' });
  });

  it('invalid time 09:60 is help', () => {
    expect(parseCommand('daily 09:60')).toEqual({ kind: 'help' });
  });

  it('invalid time 9:0 is help (single digit minutes)', () => {
    expect(parseCommand('daily 9:0')).toEqual({ kind: 'help' });
  });

  it('trailing words after valid time is help', () => {
    expect(parseCommand('daily 09:00 extra')).toEqual({ kind: 'help' });
  });

  it('malformed time format is help', () => {
    expect(parseCommand('daily 9am')).toEqual({ kind: 'help' });
  });

  // Extra spaces between words
  it('extra spaces in daily off', () => {
    expect(parseCommand('daily    off')).toEqual({ kind: 'daily-off' });
  });

  it('extra spaces in daily 09:00', () => {
    expect(parseCommand('daily    09:00')).toEqual({ kind: 'daily-set', time: '09:00' });
  });

  // Unknown commands -> help
  it('unknown command is help', () => {
    expect(parseCommand('unknown')).toEqual({ kind: 'help' });
  });

  it('partial command is help', () => {
    expect(parseCommand('dail')).toEqual({ kind: 'help' });
  });
});
