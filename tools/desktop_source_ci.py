"""Read-only publication gate for exact-source GitHub regression evidence."""
from __future__ import annotations

import contextlib
import contextvars
import hashlib
import io
import json
import math
import os
import re
import selectors
import subprocess
import zipfile
import tempfile
import time
from urllib.parse import parse_qsl, unquote, urlencode, urlsplit
from pathlib import Path


def matching_verification_plan(original, verified):
    if verified == original:
        return True
    # Explicit extended qualification adds an explanation even when source
    # changes already require every suite. It must not change any requirement.
    flags = ('build_required', 'updater', 'database', 'packaging', 'full_ui')
    if not all(original.get(flag) is True and verified.get(flag) is True for flag in flags):
        return False
    reasons = verified.get('risk_reasons')
    original_reasons = original.get('risk_reasons')
    if (not isinstance(reasons, dict) or not isinstance(original_reasons, dict)
            or 'extended' in original_reasons
            or reasons.get('extended') != ['Explicit extended qualification requested']):
        return False
    normalized = {**verified, 'risk_reasons': {key: value for key, value in reasons.items() if key != 'extended'}}
    return normalized == original


SMALL_ARCHIVE_LIMIT = 16 * 1024 * 1024
DIAGNOSTIC_ARCHIVE_LIMIT = 256 * 1024 * 1024
MEMBER_LIMIT = 8 * 1024 * 1024
API_BYTE_LIMIT = 4 * 1024 * 1024
ERROR_BYTE_LIMIT = 64 * 1024
API_TIMEOUT = 30
ARCHIVE_TIMEOUT = 120
COLLECTION_TIMEOUT = 60
COLLECTION_PAGE_LIMIT = 10
_ARTIFACT_CACHE = contextvars.ContextVar('publication_artifact_cache', default=None)


def _api_path(path):
    if not isinstance(path, str) or any(char.isspace() or ord(char) < 32 for char in path):
        raise ValueError('Expected a repository-relative GitHub API path')
    parsed = urlsplit(path)
    if (parsed.scheme or parsed.netloc or parsed.fragment
            or not re.fullmatch(r'repos/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/[^?]+', parsed.path)
            or any(part in ('.', '..') for part in unquote(parsed.path).split('/'))):
        raise ValueError('Expected a repository-relative GitHub API path')
    return parsed


def _gh_get(path, output, *, limit, timeout, label='CI evidence request'):
    """Bound one GET's wall time and both pipes; never emit credential/error text."""
    _api_path(path)
    if (type(limit) is not int or limit <= 0 or type(timeout) not in (int, float)
            or not math.isfinite(timeout) or timeout <= 0):
        raise ValueError('CI transport requires positive finite byte and time bounds')
    deadline = time.monotonic() + timeout
    process = subprocess.Popen(['gh', 'api', '--hostname', 'github.com', '--method', 'GET', path],
                               stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    size, errors, digest = 0, 0, hashlib.sha256()
    try:
        with selectors.DefaultSelector() as pending:
            pending.register(process.stdout, selectors.EVENT_READ, 'stdout')
            pending.register(process.stderr, selectors.EVENT_READ, 'stderr')
            while pending.get_map():
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise ValueError(label + ' timed out')
                for key, _ in pending.select(remaining):
                    block = os.read(key.fd, 64 * 1024)
                    if not block:
                        pending.unregister(key.fileobj)
                    elif key.data == 'stdout':
                        size += len(block)
                        if size > limit:
                            raise ValueError('CI evidence response exceeds its actual-byte transport bound')
                        output.write(block)
                        digest.update(block)
                    else:
                        errors += len(block)
                        if errors > ERROR_BYTE_LIMIT:
                            raise ValueError('CI evidence error output exceeds its transport bound')
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise ValueError(label + ' timed out')
            try:
                status = process.wait(timeout=remaining)
            except subprocess.TimeoutExpired as error:
                raise ValueError(label + ' timed out') from error
            if status != 0:
                raise ValueError(label + ' failed')
    finally:
        try:
            if process.poll() is None:
                process.kill()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired as error:
                    raise ValueError('CI evidence transport cleanup unconfirmed') from error
        finally:
            process.stdout.close()
            process.stderr.close()
    return size, digest.hexdigest()


def api(path, *, timeout=None):
    output = io.BytesIO()
    _gh_get(path, output, limit=API_BYTE_LIMIT, timeout=API_TIMEOUT if timeout is None else timeout)
    def unique(pairs):
        value = {}
        for key, item in pairs:
            if key in value:
                raise ValueError('GitHub response contains duplicate JSON fields')
            value[key] = item
        return value
    def nonfinite(_value):
        raise ValueError('GitHub response contains a nonfinite number')
    def finite_float(value):
        number = float(value)
        if not math.isfinite(number):
            nonfinite(value)
        return number
    try:
        return json.loads(output.getvalue(), object_pairs_hook=unique,
                          parse_constant=nonfinite, parse_float=finite_float)
    except RecursionError as error:
        raise ValueError('GitHub response nesting exceeds the parser limit') from error


def api_pages(path, field):
    """Read a complete bounded GitHub collection with total_count and stable IDs."""
    parsed = _api_path(path)
    query = parse_qsl(parsed.query, keep_blank_values=True)
    if (any(key in ('page', 'per_page') for key, _ in query)
            or field not in ('artifacts', 'jobs', 'workflow_runs')):
        raise ValueError('Collection reader requires an unpaged supported endpoint')
    deadline = time.monotonic() + COLLECTION_TIMEOUT
    rows, seen, total = [], set(), None
    for page in range(1, COLLECTION_PAGE_LIMIT + 1):
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise ValueError('GitHub collection timed out')
        suffix = urlencode([*query, ('per_page', 100), ('page', page)])
        value = api(parsed.path + '?' + suffix, timeout=min(API_TIMEOUT, remaining))
        count = value.get('total_count') if isinstance(value, dict) else None
        batch = value.get(field) if isinstance(value, dict) else None
        if (type(count) is not int or not 0 <= count <= COLLECTION_PAGE_LIMIT * 100
                or not isinstance(batch, list) or len(batch) > 100):
            raise ValueError('Malformed or oversized GitHub collection')
        if total is not None and count != total:
            raise ValueError('GitHub collection changed during pagination')
        total = count
        for row in batch:
            identity = row.get('id') if isinstance(row, dict) else None
            if type(identity) is not int or identity <= 0 or identity in seen:
                raise ValueError('Missing or duplicate GitHub collection identity')
            seen.add(identity)
        rows.extend(batch)
        if len(rows) == total:
            if time.monotonic() >= deadline:
                raise ValueError('GitHub collection timed out')
            return rows
        if len(rows) > total or len(batch) < 100:
            raise ValueError('GitHub collection is truncated or inconsistent')
    raise ValueError('GitHub collection exceeds its page bound')


@contextlib.contextmanager
def _artifact_scope():
    # Each publication check obtains fresh evidence; no cache survives a recheck.
    with tempfile.TemporaryDirectory(prefix='disco-ci-proof-') as folder:
        token = _ARTIFACT_CACHE.set((Path(folder), {}))
        try:
            yield
        finally:
            _ARTIFACT_CACHE.reset(token)


def _archive_metadata(row, limit):
    declared = row.get('size_in_bytes')
    expected = row.get('digest')
    if type(declared) is not int or not 0 < declared <= limit:
        raise ValueError('CI proof artifact exceeds its transport bound or lacks a valid size')
    if expected is not None and (not isinstance(expected, str) or
            not re.fullmatch(r'sha256:[0-9a-f]{64}', expected)):
        raise ValueError('Malformed CI artifact digest')
    return declared, expected


def _download_archive(repository, row, target, limit):
    declared, expected = _archive_metadata(row, limit)
    with target.open('wb') as output:
        size, digest = _gh_get(f'repos/{repository}/actions/artifacts/{row["id"]}/zip', output,
                              limit=limit, timeout=ARCHIVE_TIMEOUT, label='CI proof artifact download')
    if size != declared:
        raise ValueError('CI proof artifact size differs from its declared bytes')
    if expected is not None and expected != 'sha256:' + digest:
        raise ValueError('CI proof artifact digest differs')


def _expected_artifact_origin(repository, run, name):
    if not isinstance(run, dict) or not all(isinstance(run.get(key), dict) for key in ('repository', 'head_repository')):
        raise ValueError('Exact artifact reading requires complete expected run identity')
    expected = {'id': run.get('id'), 'repository_id': run['repository'].get('id'),
                'head_repository_id': run['head_repository'].get('id'), 'head_sha': run.get('head_sha')}
    if (any(type(expected[key]) is not int or expected[key] <= 0
            for key in ('id', 'repository_id', 'head_repository_id'))
            or type(run.get('run_attempt')) is not int or run['run_attempt'] <= 0
            or not isinstance(expected['head_sha'], str) or not re.fullmatch('[0-9a-f]{40}', expected['head_sha'])
            or run['repository'].get('full_name') != repository
            or not isinstance(name, str) or not re.fullmatch('[A-Za-z0-9][A-Za-z0-9_.-]{0,199}', name)
            or not name.endswith(f'-{run["id"]}-{run["run_attempt"]}')):
        raise ValueError('Exact artifact reading requires complete expected run identity and attempt name')
    return expected


def _artifact_member(repository, run, name, filename, *, exact):
    expected = _expected_artifact_origin(repository, run, name) if exact else None
    if _ARTIFACT_CACHE.get() is None:
        with _artifact_scope():
            return _artifact_member(repository, run, name, filename, exact=exact)
    endpoint = f'repos/{repository}/actions/runs/{run["id"]}/artifacts'
    rows = api_pages(endpoint, 'artifacts') if exact else api(endpoint + '?per_page=100')['artifacts']
    found = []
    for row in rows:
        if not isinstance(row, dict) or not isinstance(row.get('name'), str) or not row['name']:
            raise ValueError('Malformed CI artifact name')
        if row['name'] == name:
            if type(row.get('expired')) is not bool:
                raise ValueError('Malformed CI artifact expiry')
            if not row['expired']:
                found.append(row)
    if len(found) != 1:
        raise ValueError(f'Missing or ambiguous CI artifact: {name}')
    row = found[0]
    if exact:
        origin = row.get('workflow_run')
        if (not isinstance(origin, dict)
                or any(type(origin.get(key)) is not type(value) or origin.get(key) != value for key, value in expected.items())
                or not isinstance(row.get('digest'), str) or not re.fullmatch('sha256:[0-9a-f]{64}', row['digest'])):
            raise ValueError('CI artifact does not bind the exact expected run, repository, head and digest')
    # Only the exact aggregate diagnostic family receives the larger disk budget.
    diagnostic = name == f'everyday-million-{run["id"]}-{run.get("run_attempt")}'
    limit = DIAGNOSTIC_ARCHIVE_LIMIT if diagnostic else SMALL_ARCHIVE_LIMIT
    folder, cache = _ARTIFACT_CACHE.get()
    # Validate each observation before lookup: integer and float keys can compare equal.
    declared, digest = _archive_metadata(row, limit)
    key = (repository, row['id'], declared, digest, limit)
    if key not in cache:
        target = folder / f'archive-{len(cache)}.zip'
        _download_archive(repository, row, target, limit)
        cache[key] = target
    # Read only one unique explicitly named member; never extract remote paths.
    with zipfile.ZipFile(cache[key]) as archive:
        members = [member for member in archive.infolist() if member.filename == filename]
        if len(members) != 1 or (exact and members[0].orig_filename != filename):
            raise ValueError('Missing or duplicate CI proof member')
        if members[0].file_size > MEMBER_LIMIT:
            raise ValueError('CI proof member exceeds its metadata bound')
        with archive.open(members[0]) as stream:
            raw = stream.read(MEMBER_LIMIT + 1)
        if len(raw) > MEMBER_LIMIT:
            raise ValueError('CI proof member exceeds its actual-byte metadata bound')
        return raw, row


def artifact_bytes(repository, run, name, filename):
    """Return exact member bytes and authenticated metadata, without decoding JSON.

    The caller still owns current-PR/attempt selection and strict payload validation.
    An attempt-suffixed artifact name is not independent proof of its producer job.
    """
    return _artifact_member(repository, run, name, filename, exact=True)


def artifact(repository, run, name, filename, *, with_digest=False):
    # Preserve the existing publication/reuse reader's parsed return contract.
    raw, _ = _artifact_member(repository, run, name, filename, exact=False)
    parsed = json.loads(raw)
    return (parsed, hashlib.sha256(raw).hexdigest()) if with_digest else parsed


def successful(run, path, source=None):
    if (run.get('path') != '.github/workflows/' + path
            or run.get('status') != 'completed' or run.get('conclusion') != 'success'
            or source is not None and run.get('head_sha') != source):
        raise ValueError(f'Required exact-source CI is missing, pending or failed: {path}')


def require_jobs(repository, run, names):
    jobs = api(f'repos/{repository}/actions/runs/{run["id"]}/attempts/{run["run_attempt"]}/jobs?per_page=100')['jobs']
    for name in names:
        matches = [job for job in jobs if job['name'] == name]
        if len(matches) != 1 or matches[0]['conclusion'] != 'success':
            raise ValueError(f'CI lacks required successful job: {name}')


def require_tag(repository, tag, source, *, allow_missing=False):
    refs = api(f'repos/{repository}/git/matching-refs/tags/{tag}')
    exact = [ref for ref in refs if ref['ref'] == 'refs/tags/' + tag]
    if not exact and allow_missing:
        return
    if len(exact) != 1:
        raise ValueError('Missing or ambiguous publication tag')
    target = exact[0]['object']
    if target['type'] == 'tag':
        target = api(f'repos/{repository}/git/tags/{target["sha"]}')['object']
    if target.get('type') != 'commit' or target.get('sha') != source:
        raise ValueError('Publication tag differs from the qualified source')


def require_source_ci(repository, source, candidate_run_id, verification_run_id=None):
    with _artifact_scope():
        return _require_source_ci(repository, source, candidate_run_id, verification_run_id)


def _require_source_ci(repository, source, candidate_run_id, verification_run_id=None):
    if repository not in {'maxwellsdm1867/Rieke-OS', 'maxwellsdm1867/disco'}:
        raise ValueError('Unexpected publication repository')
    if not isinstance(source, str) or not re.fullmatch('[0-9a-f]{40}', source):
        raise ValueError('Publication requires a full source commit')
    if not re.fullmatch('[1-9][0-9]*', str(candidate_run_id)):
        raise ValueError('Publication requires a successful desktop candidate run ID')
    if verification_run_id is not None and (not re.fullmatch('[1-9][0-9]*', str(verification_run_id))
            or str(verification_run_id) == str(candidate_run_id)):
        raise ValueError('Publication requires a separate desktop verification run ID')
    receipts = {}
    for workflow in ('workspace-ci.yml', 'everyday-million.yml'):
        rows = api(f'repos/{repository}/actions/workflows/{workflow}/runs?head_sha={source}&per_page=1')['workflow_runs']
        if not rows:
            raise ValueError(f'Missing exact-source CI: {workflow}')
        run = rows[0]  # The latest run must pass; never pick an older green run.
        successful(run, workflow, source)
        receipts[workflow] = run
    regression = artifact(repository, receipts['workspace-ci.yml'], 'adopted-architecture-plan', 'architecture-plan.json')
    if (regression.get('head') != source or regression.get('dirty') is not False
            or regression.get('selection') != 'all' or regression.get('source_changed') is not True):
        raise ValueError('Publication requires full_checks on the exact clean source, not a PR merge or documentation-only plan')
    require_jobs(repository, receipts['workspace-ci.yml'],
        ['Adopted architecture contract discovery', 'frontend', 'python',
         'Scoped desktop lifecycle contracts', 'Apple Silicon native project lifecycle and transfer'])
    run = receipts['everyday-million.yml']
    require_jobs(repository, run,
        ['Backend million query regression', 'Browser million workflow regression',
         'Actual million metadata query regression', 'macOS foreground trace regression'])
    # Read the bounded proof, never the full browser/native diagnostic archive.
    # Recompute the existing policy so a stale green comparison cannot qualify
    # changed, incomplete or incomparable trace observations.
    if __package__:
        from tools.benchmark_prepared_geometry import compare as compare_trace
    else:
        from benchmark_prepared_geometry import compare as compare_trace
    trace_name = f'trace-macos-proof-{run["id"]}-{run["run_attempt"]}'
    trace_before = artifact(repository, run, trace_name, 'baseline/receipt.json')
    trace_after = artifact(repository, run, trace_name, 'candidate/receipt.json')
    trace_comparison = artifact(repository, run, trace_name, 'comparison.json')
    if (trace_before.get('source_start', {}).get('commit') != '4de896f2e0b4ea966b5a428c3d2314f93fba935f'
            or trace_after.get('source_start', {}).get('commit') != source):
        raise ValueError('Foreground trace proof differs from the pinned baseline or publication source')
    expected_trace = compare_trace(trace_before, trace_after)
    if expected_trace.get('status') != 'passed' or trace_comparison != expected_trace:
        raise ValueError('Missing, failed or mismatched foreground trace comparison')
    name = f'everyday-million-{run["id"]}-{run["run_attempt"]}'
    candidate_digests = {}
    for filename in ('candidate/receipt.json', 'workflow-candidate/receipt.json'):
        receipt, candidate_digests[filename] = artifact(repository, run, name, filename, with_digest=True)
        start = receipt.get('source_start', {})
        if (receipt.get('status') != 'passed' or start.get('commit') != source
                or start.get('status') != '' or receipt.get('source_end') != start):
            raise ValueError('Benchmark evidence does not measure the exact clean publication source')
    for filename in ('pinned-comparison.json', 'previous-comparison.json',
                     'workflow-pinned-comparison.json', 'workflow-previous-comparison.json'):
        comparison = artifact(repository, run, name, filename)
        if comparison.get('status') != 'passed' or comparison.get('review_required') != []:
            raise ValueError('Publication is blocked by a missing or failed performance comparison')
        receipt_name = 'workflow-candidate/receipt.json' if filename.startswith('workflow-') else 'candidate/receipt.json'
        # Query comparisons identify the source through the exact receipt hash;
        # browser comparisons additionally declare its commit explicitly.
        if (comparison.get('candidate_commit', source) != source
                or filename.startswith('workflow-') and comparison.get('candidate_commit') != source
                or comparison.get('candidate_receipt_sha256') != candidate_digests[receipt_name]):
            raise ValueError('Performance comparison differs from the exact candidate receipt')
    candidate = api(f'repos/{repository}/actions/runs/{candidate_run_id}')
    if verification_run_id is None:
        successful(candidate, 'desktop-candidate.yml')
    elif (candidate.get('path') != '.github/workflows/desktop-candidate.yml'
            or candidate.get('status') != 'completed'):
        raise ValueError('Original desktop candidate must be completed in the required workflow')
    plan = artifact(repository, candidate, 'desktop-release-plan', 'release-plan.json')
    flags = ('updater', 'database', 'packaging', 'full_ui')
    if (plan.get('head') != source or plan.get('build_required') is not True
            or any(type(plan.get(flag)) is not bool for flag in flags)):
        raise ValueError('Candidate plan does not build the publication source')
    suites = ['smoke'] + [suite for flag, suite in
        [('updater', 'updater'), ('database', 'database'), ('packaging', 'packaging'), ('full_ui', 'ui')]
        if plan[flag]]
    proof = {'source_commit': source, 'regression_run': receipts['workspace-ci.yml']['id'],
             'million_run': run['id'], 'candidate_run': candidate['id']}
    if verification_run_id is None:
        require_jobs(repository, candidate, ['build', *[f'Verify {suite}' for suite in suites]])
        return proof
    # A repaired test harness may verify immutable original build bytes. It does
    # not replace the original build or relax exact-source/performance gates.
    if candidate.get('id') != int(candidate_run_id):
        raise ValueError('Original candidate run identity differs')
    require_jobs(repository, candidate, ['build'])
    verification = api(f'repos/{repository}/actions/runs/{verification_run_id}')
    successful(verification, 'desktop-candidate.yml')
    if verification.get('id') != int(verification_run_id):
        raise ValueError('Verification run identity differs')
    harness = verification.get('head_sha')
    if not isinstance(harness, str) or not re.fullmatch('[0-9a-f]{40}', harness):
        raise ValueError('Verification requires an exact harness commit')
    verified_plan = artifact(repository, verification, 'desktop-release-plan', 'release-plan.json')
    if (not matching_verification_plan(plan, verified_plan) or verified_plan.get('build_required') is not True
            or any(type(verified_plan.get(flag)) is not bool for flag in flags)):
        raise ValueError('Verification plan differs from the original exact-source candidate plan')
    require_jobs(repository, verification, [f'Verify {suite}' for suite in suites])
    descriptor = artifact(repository, candidate, 'desktop-release-metadata', 'desktop-release.json')
    archive = descriptor.get('archive', {})
    if (descriptor.get('source_commit') != source or descriptor.get('source_dirty') is not False
            or not isinstance(archive, dict) or not isinstance(archive.get('filename'), str)
            or not re.fullmatch(r'Disco-[0-9]+\.[0-9]+\.[0-9]+-arm64\.zip', archive['filename'])
            or not isinstance(archive.get('sha256'), str)
            or not re.fullmatch('[0-9a-f]{64}', archive['sha256'])
            or type(archive.get('size')) is not int or archive['size'] <= 0):
        raise ValueError('Original candidate metadata lacks an exact clean archive identity')
    for suite in suites:
        provenance = artifact(repository, verification, f'desktop-proof-{suite}',
                              'desktop-verification-provenance.json')
        inventory = provenance.get('artifacts')
        measured = inventory.get(archive['filename']) if isinstance(inventory, dict) else None
        if (provenance.get('format') != 'rieke-desktop-verification'
                or provenance.get('source_commit') != source
                or str(provenance.get('candidate_run_id')) != str(candidate_run_id)
                or provenance.get('suite') != suite or provenance.get('harness_commit') != harness
                or not isinstance(measured, dict) or measured.get('sha256') != archive['sha256']
                or type(measured.get('size')) is not int or measured['size'] != archive['size']):
            raise ValueError(f'Verification provenance does not bind the original archive and harness: {suite}')
    return {**proof, 'verification_run': verification['id']}
