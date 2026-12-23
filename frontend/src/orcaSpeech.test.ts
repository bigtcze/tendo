import { describe, expect, it } from 'vitest';
import { speechUtterances } from '../e2e/orcaSpeech';

describe('Orca speech transcript parsing', () => {
  it('returns the non-empty utterances in order from a CRLF transcript', () => {
    const transcript = [
      'Orca version 46.0',
      "SPEECH OUTPUT: 'Heading level 1, Sign in'",
      'FOCUS: button',
      "SPEECH OUTPUT: ''",
      "SPEECH OUTPUT: 'Button, Done'",
      '',
    ].join('\r\n');
    expect(speechUtterances(transcript)).toEqual(['Heading level 1, Sign in', 'Button, Done']);
  });

  it('unescapes quotes and keeps a backslash that ends an utterance', () => {
    expect(speechUtterances("SPEECH OUTPUT: 'Don\\'t stop'")).toEqual(["Don't stop"]);
    expect(speechUtterances("SPEECH OUTPUT: 'C:\\'")).toEqual(['C:\\']);
  });

  it('yields nothing for a line without a closing quote', () => {
    expect(speechUtterances("SPEECH OUTPUT: 'unfinished speech")).toEqual([]);
  });

  it('rejects a malformed line of escapes with no closing quote without backtracking', () => {
    const malformed = `SPEECH OUTPUT:'${'\\&'.repeat(30)}`;
    expect(speechUtterances(malformed)).toEqual([]);
  }, 1_000);
});
