// Orca logs each utterance as `SPEECH OUTPUT: '<text>'`, escaping quotes as `\'`. Inside the quotes a backslash
// always starts an escape (`\\[\s\S]`), except that a final backslash may end the text right before the closing quote
// (`'C:\'`). Keeping backslashes out of the plain-character branch leaves no ambiguous way to split a line, so a
// malformed line without a closing quote cannot backtrack exponentially (CodeQL js/redos).
const SPEECH_OUTPUT = /SPEECH OUTPUT:\s*'((?:\\[\s\S]|[^'\\])*\\?)'/;

/** Returns the non-empty spoken utterances in a transcript, in order. Lines without a closed quote are ignored. */
export function speechUtterances(transcript: string): string[] {
  return transcript.split(/\r?\n/)
    .filter((line) => line.includes('SPEECH OUTPUT:'))
    .map((line) => line.match(SPEECH_OUTPUT)?.[1]?.replace(/\\'/g, "'").trim() ?? '')
    .filter(Boolean);
}
