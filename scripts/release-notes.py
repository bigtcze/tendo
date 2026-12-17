#!/usr/bin/env python3
"""Release notes of an annotated stable release tag (.github/workflows/release.yml).

Usage: release-notes.py TAG OUTFILE   (run inside the checkout, with the tag object fetched)

TAG must be a stable vX.Y.Z annotated tag that points at $GITHUB_SHA and whose message carries meaningful notes.
The message is written to OUTFILE verbatim (subject and body as stored, Markdown headings included), except that
the PGP/SSH signature block of a signed tag is removed. Nothing is written when a check fails: the failure is
reported on stderr as `::error::` and the exit status is 1. The tag name and message are only ever read as data.
"""
import argparse
import os
import re
import subprocess
import sys
from pathlib import Path

STABLE_TAG_RE = re.compile(r'v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)')
# Lines that name the release but do not explain it: Markdown headings (the `# vX.Y.Z` title), HTML comments,
# a bare version or `Tendo vX.Y.Z` title, and GitHub's changelog and compare links.
BOILERPLATE_RES = [re.compile(pattern, re.IGNORECASE) for pattern in (
    r'#{1,6}(?:\s.*)?',
    r'<!--.*-->',
    r'(?:tendo\s+|release\s+)?v?\d+(?:\.\d+)*(?:[-+][0-9A-Za-z.+-]*)?',
    r'[*_]*full changelog[*_]*:.*',
    r'https?://\S+/compare/\S+',
)]
PLACEHOLDER_RE = re.compile(r'[\W_]*(?:todo|tbd|wip|placeholder|release notes|changelog|n/a|none)[\W_]*',
                            re.IGNORECASE)


class NotesError(Exception):
    pass


def git(*args):
    """Run git in the current checkout with an argument list (never a shell) and return its stdout bytes."""
    result = subprocess.run(['git', *args], capture_output=True)
    if result.returncode != 0:
        raise NotesError(f'git {args[0]} failed: {result.stderr.decode(errors="replace").strip()}')
    return result.stdout


def is_boilerplate(line):
    return PLACEHOLDER_RE.fullmatch(line) is not None or any(pattern.fullmatch(line) for pattern in BOILERPLATE_RES)


def tag_message(ref):
    """The stored tag message without the signature block; for-each-ref ends each record with one newline."""
    contents = git('for-each-ref', ref, '--format=%(contents)')
    signature = git('for-each-ref', ref, '--format=%(contents:signature)')
    message = contents[:-1] if contents.endswith(b'\n') else contents
    block = signature[:-1] if signature.endswith(b'\n') else signature
    if block:
        index = message.rfind(block)
        if index < 0:
            raise NotesError(f'cannot separate the signature block from {ref}')
        message = message[:index].rstrip(b'\n') + b'\n'
    return message


def release_notes(tag, sha):
    """Return the verbatim release notes of annotated stable TAG, which must point at commit SHA."""
    if not STABLE_TAG_RE.fullmatch(tag):
        raise NotesError(f'{tag!r} is not a stable vX.Y.Z tag')
    if not sha:
        raise NotesError('GITHUB_SHA is not set')
    ref = f'refs/tags/{tag}'
    kinds = git('for-each-ref', ref, '--format=%(objecttype)').split()
    if not kinds:
        raise NotesError(f'tag {tag} does not exist; fetch it before running this check')
    if kinds != [b'tag']:
        raise NotesError(f'{tag} is not an annotated tag; a lightweight tag cannot carry release notes')
    target = git('rev-parse', '--verify', f'{ref}^{{commit}}').decode().strip()
    if target != sha:
        raise NotesError(f'{tag} points at {target}, not GITHUB_SHA ({sha})')
    message = tag_message(ref)
    try:
        lines = message.decode('utf-8').splitlines()
    except UnicodeDecodeError as error:
        raise NotesError(f'the message of {tag} is not UTF-8') from error
    if not [line for line in (raw.strip() for raw in lines) if line and not is_boilerplate(line)]:
        raise NotesError(f'{tag} has no meaningful release notes: its message is empty or has only headings, '
                         'version titles, links or placeholders')
    return message


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('tag')
    parser.add_argument('outfile')
    args = parser.parse_args(argv)
    try:
        message = release_notes(args.tag, os.environ.get('GITHUB_SHA', ''))
    except NotesError as error:
        print(f'::error::release notes for {args.tag}: {error}', file=sys.stderr)
        return 1
    Path(args.outfile).write_bytes(message)
    print(f'{args.tag}: {len(message)} bytes of release notes from the annotated tag')
    return 0


if __name__ == '__main__':
    sys.exit(main())
