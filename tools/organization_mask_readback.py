#!/usr/bin/env python3
"""Inspect sealed synthetic mask downloads, submitted controls and curation snapshots.

The launcher owns native request and UI observations. This reader only checks
retained files against the externally bound fixture, identities and checker.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
from pathlib import Path
import re
import uuid


SCENARIO = 'mask-json-roundtrip-v1'
REFUSALS = ('truncated', 'protocol', 'foreign', 'missing', 'duplicate', 'boolean', 'source')
FOREIGN = '00000000-0000-4000-8000-000000000000'
EXCLUDED = (59, 61)
REVIEWED = 0


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read(path, limit=65536):
    require(path.resolve(strict=True) == path.absolute() and path.is_file(),
            f'Expected regular unlinked path for {path.name}')
    with path.open('rb') as handle:
        data = handle.read(limit + 1)
    require(0 < len(data) <= limit, f'Invalid byte count for {path.name}')
    return data


def sha(data):
    return hashlib.sha256(data).hexdigest()


def decode(data):
    def unique(pairs):
        result = dict(pairs)
        require(len(result) == len(pairs), 'Duplicate JSON key')
        return result

    def finite(value):
        number = float(value)
        require(math.isfinite(number), 'Nonfinite JSON number')
        return number

    return json.loads(data.decode('utf-8'), object_pairs_hook=unique,
                      parse_float=finite, parse_constant=finite)


def fields(value, keys, label):
    require(isinstance(value, dict) and set(value) == set(keys), f'Wrong {label} fields')


def same(actual, expected, label):
    # Python equality alone accepts True as 1 and 1.0 as an integer.
    require(json.dumps(actual, sort_keys=True) == json.dumps(expected, sort_keys=True),
            f'{label} differs')


def identity(value):
    require(isinstance(value, str) and str(uuid.UUID(value)) == value, 'Noncanonical UUID')
    return value


def digest(value):
    require(isinstance(value, str) and re.fullmatch('[a-f0-9]{64}', value), 'Invalid SHA256')
    return value


def oracle_ids(oracle):
    require(oracle['format'] == 'disco-organization-oracle', 'Wrong oracle format')
    same(oracle['version'], 1, 'Oracle version')
    rows = oracle['epochs']
    require(isinstance(rows, list) and len(rows) == 63, 'Expected 63 oracle epochs')
    same([row['ordinal'] for row in rows], list(range(63)), 'Oracle ordinals')
    ids = [identity(row['uuid']) for row in rows]
    require(len(set(ids)) == 63 and FOREIGN not in ids, 'Invalid oracle membership')
    same([cell['epoch_ids'] for cell in oracle['cells']], [ids[:61], ids[61:]], 'Cell membership')
    same(oracle['tag_ids'], ids[61:], 'Cell B tag membership')
    return ids


def normalized(rows, ids):
    require(isinstance(rows, list) and len(rows) == len(ids), 'Wrong epoch count')
    by_id = {row['epoch_uuid']: row for row in rows}
    require(set(by_id) == set(ids), 'Wrong or repeated epoch UUID')
    return [by_id[key] for key in ids]


def mask(expected, ids):
    return {'format': 'recording-selection-mask', 'version': 1,
            'protocol_uuid': expected['protocol_uuid'], 'source_revisions': expected['source_revisions'],
            'epochs': [{'epoch_uuid': key, 'included': n not in EXCLUDED}
                       for n, key in enumerate(ids)]}


def check_refusal(data, reason, expected, ids):
    """Each submitted negative must isolate exactly the intended defect."""
    target = mask(expected, ids)
    rows = target['epochs']
    if reason == 'truncated':
        # The retained submission omits precisely the final closing brace.
        data += b'}'
    elif reason == 'protocol':
        target['protocol_uuid'] = FOREIGN
    elif reason == 'foreign':
        rows[0]['epoch_uuid'] = FOREIGN
    elif reason == 'missing':
        rows.pop()
    elif reason == 'duplicate':
        rows[1]['epoch_uuid'] = ids[0]
    elif reason == 'boolean':
        rows[0]['included'] = 1
    elif reason == 'source':
        target['source_revisions'] = ['0' * 64]
    same(decode(data), target, f'Submission for {reason}')


def check_snapshots(snapshots, expected, ids, reopened):
    stages = ['initial', 'reviewed', 'before', 'restored', 'after', *REFUSALS]
    if reopened:
        stages.append('reopened')
    fields(snapshots, stages, 'snapshot collection')
    bindings = {key: expected[key] for key in ('project_uuid', 'protocol_uuid', 'profile_uuid')}
    fingerprints = {}
    revisions = set()
    for stage in stages:
        snapshot = snapshots[stage]
        fields(snapshot, [*bindings, 'query_revision', 'epochs'], stage)
        same({key: snapshot[key] for key in bindings}, bindings, f'{stage} identities')
        revision = snapshot['query_revision']
        require(isinstance(revision, str) and
                re.fullmatch(r'(?:protocol-state-v[45]:)?[0-9a-f]{64}', revision),
                f'Invalid query revision at {stage}')
        if stage in REFUSALS:
            same(revision, snapshots['after']['query_revision'], f'{stage} query revision')
        elif stage != 'reopened':
            # A publication nonce can rotate on cold reopen.
            require(revision not in revisions, f'No fresh query revision at {stage}')
            revisions.add(revision)

        # CurationStore advances only rows whose persisted values change.
        transitions = {'initial': 0, 'reviewed': 0, 'before': 1, 'restored': 2}.get(stage, 3)
        for n, row in enumerate(normalized(snapshot['epochs'], ids)):
            key = ids[n]
            if stage == 'initial':
                fingerprints[key] = digest(row['metadata_fingerprint'])
            reviewed = n == REVIEWED and stage != 'initial'
            edits = transitions if n in EXCLUDED else 0
            tags = [{'tag': expected['tag'], 'profile_uuid': expected['profile_uuid']}] if n >= 61 else []
            same(row, {'epoch_uuid': key, 'included': edits % 2 == 0,
                       'review_state': 'approved' if reviewed else 'unreviewed', 'reviewed': reviewed,
                       'tags': [], 'metadata_fingerprint': fingerprints[key], 'revision': edits + int(reviewed),
                       'approval_stale': False, 'shared_tags': tags}, f'{stage} epoch {n}')


def check(oracle, expected, artifacts):
    expectation = read(expected)
    spec = decode(expectation)
    fields(spec, ('scenario', 'phase', 'oracle_sha256', 'h5_sha256', 'checker_sha256', 'source_revisions',
                  'project_uuid', 'protocol_uuid', 'profile_uuid', 'tag', 'excluded_ordinals',
                  'reviewed_ordinals', 'artifact_sha256'), 'expectation')
    require(spec['scenario'] == SCENARIO and spec['phase'] in ('first', 'reopened'), 'Wrong scenario or phase')
    reopened = spec['phase'] == 'reopened'
    for key in ('project_uuid', 'protocol_uuid', 'profile_uuid'):
        identity(spec[key])
    require(spec['protocol_uuid'] != FOREIGN and spec['h5_sha256'] != '0' * 64, 'Negative control collision')
    tag = spec['tag']
    require(isinstance(tag, str) and tag.startswith('organization-'), 'Wrong group tag')
    identity(tag.removeprefix('organization-'))
    same(spec['excluded_ordinals'], list(EXCLUDED), 'Exclusion rule')
    same(spec['reviewed_ordinals'], [REVIEWED], 'Review rule')
    same(spec['source_revisions'], [digest(spec['h5_sha256'])], 'Source revisions')
    same(sha(read(Path(__file__))), spec['checker_sha256'], 'Checker SHA256')
    oracle_data = read(oracle, 512 * 1024)
    same(sha(oracle_data), spec['oracle_sha256'], 'Oracle SHA256')
    ids = oracle_ids(decode(oracle_data))

    downloads = ['mixed-before.json', 'mixed-after.json', 'mixed-final.json']
    if reopened:
        downloads.append('mixed-reopened.json')
    submissions = {f'negative-{reason}.json': reason for reason in REFUSALS}
    hashes = spec['artifact_sha256']
    fields(hashes, [*downloads, *submissions, 'snapshots.json'], 'artifact hash map')

    def verified(name, limit=65536):
        data = read(artifacts / name, limit)
        same(sha(data), hashes[name], name + ' SHA256')
        return data

    for name in downloads:
        actual = decode(verified(name))
        actual['epochs'] = normalized(actual['epochs'], ids)
        same(actual, mask(spec, ids), name)
    for name, reason in submissions.items():
        check_refusal(verified(name), reason, spec, ids)
    check_snapshots(decode(verified('snapshots.json', 2 * 1024 * 1024)), spec, ids, reopened)
    return {'status': 'passed', 'scenario': SCENARIO, 'phase': spec['phase'], 'epochs': 63,
            'included': 61, 'project_uuid': spec['project_uuid'], 'protocol_uuid': spec['protocol_uuid'],
            'profile_uuid': spec['profile_uuid'], 'expected_sha256': sha(expectation), 'artifact_sha256': hashes}


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    for name in ('oracle', 'expected', 'artifacts', 'output'):
        parser.add_argument('--' + name, type=Path, required=True)
    args = parser.parse_args()
    result = check(args.oracle, args.expected, args.artifacts)
    with args.output.open('x', encoding='utf-8') as output:
        json.dump(result, output, indent=2, sort_keys=True)
        output.write('\n')


if __name__ == '__main__':
    main()
