#!/usr/bin/env python3
"""One entry point for existing Disco verification owners.

This first adapter executes source checks, not native/performance qualification.
The pr profile records those outstanding requirements and cannot pass without
them. Receipts are local execution evidence, never independent review approval.
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.metadata
import json
import os
from pathlib import Path
import platform
import re
import shutil
import signal
import stat
import subprocess
import sys
import time

import architecture_guard as architecture
import desktop_release_plan
import desktop_source_ci
import integration_scope
import scientific_scenario_coverage as coverage


ROOT = Path(__file__).resolve().parents[1]
FORMAT = 'disco-verification'
PLAN_BYTE_LIMIT = 4 * 1024 * 1024
PROFILES = ('diagnostic', 'source', 'pr')
INPUTS = (
    'desktop/scientific-scenarios-v2.json', 'desktop/scientific-scenarios-v3.json',
    'tools/scientific_scenario_runs.py', 'tools/scientific_scenario_coverage.py',
    'tools/scientific_scenario_readbacks.py', 'tools/scientific_scenario_recovery.py',
    'tools/verify.py', 'tools/architecture_guard.py', 'tools/architecture_module_policy.py',
    'tools/integration_scope.py', 'tools/desktop_release_plan.py',
    'tools/integration_reuse.py', 'tools/desktop_source_ci.py', 'desktop/scientific-scenarios.json',
    'docs/architecture/adopted-port-checks.json', 'benchmarks/registry.json',
    '.github/workflows/workspace-ci.yml', '.github/workflows/integration.yml',
    '.github/workflows/everyday-million.yml', 'python/workspace-runtime.lock',
    'desktop/requirements.lock', 'desktop/scientific-wheels.lock',
    'workspace-app/package-lock.json', 'workspace-app/package.json', 'workspace-app/runTests.mjs',
    'tools/epoch-types/package.json', 'tools/epoch-types/package-lock.json',
    '.github/workflows/verify.yml', '.github/workflows/desktop-candidate.yml',
    '.github/workflows/workspace-release-candidate.yml',
    'workspace-app/type-fixtures/epoch-source.json', 'workspace-app/src/epoch-browser/epochBrowserTypes.test.js',
    'desktop/package-lock.json',
    'desktop/application-profile.json', 'rieke-release.json',
)
COMPARATORS = {'core': 'tools/benchmark.py', 'everyday': 'tools/benchmark_everyday.py',
               'workflow': 'tools/benchmark_workflow.py'}
GIT_REDIRECTORS = frozenset(('GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE',
    'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE',
    'GIT_CEILING_DIRECTORIES', 'GIT_DISCOVERY_ACROSS_FILESYSTEM', 'GIT_SHALLOW_FILE',
    'GIT_REPLACE_REF_BASE'))
ENVIRONMENT_POLICY = {
    'preferences': 'fresh per-command RIEKE_PREFERENCES_DIR inside owned output',
    'home': 'unchanged; individual test fixtures retain ownership of their HOME/project isolation',
    'node_options': 'must be unset; inherited reporters/loaders cannot redefine verification',
}


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def require_git_environment():
    forbidden = any(name in GIT_REDIRECTORS for name in os.environ)
    configured = {name for name in os.environ if name.startswith('GIT_CONFIG')}
    if configured:
        # The execution host supplies credential/HTTP policy through indexed
        # configuration. Preserve it; neither family redirects local Git state.
        # Other configuration can override repository paths or hide changes.
        count = os.environ.get('GIT_CONFIG_COUNT', '')
        if not re.fullmatch(r'\d{1,3}', count):
            forbidden = True
        else:
            expected = {'GIT_CONFIG_COUNT'}
            for index in range(int(count)):
                key, value = f'GIT_CONFIG_KEY_{index}', f'GIT_CONFIG_VALUE_{index}'
                expected.update((key, value))
                name = os.environ.get(key, '').lower()
                if not (name.startswith(('credential.', 'http.')) or name == 'safe.directory'):
                    forbidden = True
            forbidden |= configured != expected
    if forbidden:
        raise ValueError('Repository-redirecting GIT_* environment variables must be unset')


def git(root, *args):
    require_git_environment()
    result = subprocess.run(['git', '-C', str(root), *args], text=True,
                            capture_output=True, check=False)
    if result.returncode:
        raise ValueError(result.stderr.strip() or 'Git inspection failed')
    return result.stdout.strip()


def snapshot(root):
    if Path(git(root, 'rev-parse', '--show-toplevel')).resolve() != root:
        raise ValueError('Git resolved a different worktree than the requested source')
    flags = git(root, 'ls-files', '-v', '-z').split('\0')
    if any(row and (row[0].islower() or row.startswith('S ')) for row in flags):
        raise ValueError('Verification refuses assume-unchanged and skip-worktree index flags')
    return {'head': git(root, 'rev-parse', 'HEAD'), 'tree': git(root, 'rev-parse', 'HEAD^{tree}'),
            'dirty': bool(git(root, 'status', '--porcelain', '--untracked-files=normal'))}


def input_hashes(root):
    result = {}
    for name in INPUTS:
        path = root / name
        if path.is_symlink() or not path.is_file():
            raise ValueError('Missing or symlinked verification input: ' + name)
        result[name] = sha(path)
    return result


def runtime():
    packages = {}
    for name in ('numpy', 'scipy', 'h5py', 'datajoint', 'Flask', 'psutil'):
        try:
            packages[name] = importlib.metadata.version(name)
        except importlib.metadata.PackageNotFoundError:
            packages[name] = None
    versions = {}
    for name in ('node', 'npm'):
        executable = shutil.which(name)
        try:
            value = subprocess.run([executable, '--version'], capture_output=True, text=True,
                                   timeout=10, check=True).stdout.strip() if executable else None
        except (OSError, subprocess.SubprocessError):
            value = None
        versions[name] = {'executable': executable, 'version': value}
    return {'python': platform.python_version(), 'python_executable': sys.executable,
            'platform': platform.platform(), 'machine': platform.machine(),
            'packages': packages, **versions}


def safe_interpreter():
    # Testing the installed runtime can create cache files and invalidate its seal.
    if '.app/Contents/' in str(Path(sys.executable).resolve()):
        raise ValueError('Use a provisioned test Python, not an app-bundled interpreter')


def doctor(root):
    safe_interpreter()
    env = runtime()
    missing = [name for name in ('node', 'npm') if not env[name]['version']]
    missing += [name for name in ('workspace-app/node_modules',) if not (root / name).is_dir()]
    compiler = 'tools/epoch-types/node_modules/typescript/lib/typescript.js'
    if not (root / compiler).is_file() or (root / compiler).resolve() != root / compiler:
        missing.append(compiler)
    missing += [name for name, version in env['packages'].items() if version is None]
    parser = root / '.rieke-runtime/retinanalysis/src/retinanalysis'
    selected_parser = Path(os.environ.get('RETINANALYSIS_DIR') or root / '.rieke-runtime/retinanalysis')
    if not selected_parser.is_absolute():
        selected_parser = root / selected_parser
    parser_inputs = {
        'checkout-local parser settings': parser / 'config/settings.py',
        'checkout-local parser initializer': parser / '__init__.py',
        'checkout-local parser source': parser / 'utils/parse_data.py',
        'selected parser source': selected_parser / 'src/retinanalysis/utils/parse_data.py',
    }
    missing += [name for name, path in parser_inputs.items() if not path.is_file()]
    if 'RIEKE_TEST_DOM_MODULE' in os.environ:
        missing.append('RIEKE_TEST_DOM_MODULE must be unset')
    if 'NODE_OPTIONS' in os.environ:
        missing.append('NODE_OPTIONS must be unset')
    return {'format': FORMAT, 'version': 1, 'mode': 'doctor',
            'status': 'blocked' if missing else 'ready', 'source': snapshot(root),
            'runtime': env, 'missing_prerequisites': missing,
            'qualification': 'none',
            'environment_policy': ENVIRONMENT_POLICY,
            'limits': ['Readiness does not validate scientific dependencies or qualify an application.',
                       'No dependency installation, app launch or project access was performed.']}


def plan(root, base, head='HEAD', profile='pr'):
    safe_interpreter()
    require_git_environment()
    if root != ROOT:
        raise ValueError("Run the target checkout's tools/verify.py; --root must match its source root")
    if profile not in PROFILES:
        raise ValueError('Unknown verification profile')
    if not base:
        raise ValueError('An explicit ancestor --base is required')
    catalog = architecture.catalog(root)
    selected = architecture.affected_plan(root, catalog, base, head, False)
    integration = integration_scope.select(selected['changed_paths'])
    release = desktop_release_plan.plan(root, selected['base'], selected['head'])
    source = snapshot(root)
    if source['dirty'] or source['head'] != selected['head']:
        raise ValueError('Verification requires clean committed source, including diagnostic planning')
    return {'format': FORMAT, 'version': 1, 'mode': 'plan', 'status': 'planned',
            'profile': profile, 'source': source, 'base': selected['base'],
            'architecture': selected, 'integration': integration, 'desktop_release': release,
            'input_sha256': input_hashes(root),
            'harness': {'root': str(ROOT), 'sha256': sha(Path(__file__))},
            'environment_policy': ENVIRONMENT_POLICY,
            'qualification': 'none', 'independent_review': 'not-performed'}


def command_steps(root, selected, *, python=None):
    """Mirror the existing source workflow; do not replace its policy owners."""
    py = python or sys.executable
    guard = [py, '-B', str(root / 'tools/architecture_guard.py')]
    steps = [('architecture-metadata', guard + ['check', '--language', 'metadata'], root, None)]
    if selected['profile'] == 'diagnostic':
        return steps
    policy = selected['architecture']
    if not policy['documentation_only']:
        if policy['python_required']:
            steps.append(('architecture-python', guard + ['check', '--language', 'python'], root, None))
            if policy['source_changed']:
                steps += [
                    ('release-validation', [py, '-B', 'tools/build_release.py', '--validate-only'], root, None),
                    ('application-profile', [py, '-B', 'tools/desktop_application_profile.py'], root, None),
                    ('python-central', [py, '-B', '-m', 'unittest', 'discover', '-s', 'python/tests', '-p', 'test_*.py', '-v'], root, 'python'),
                    ('python-owners', [py, '-B', '-m', 'unittest', 'discover', '-s', 'python/disco', '-t', 'python', '-p', 'test_*.py', '-v'], root, 'python'),
                ]
            else:
                steps.append(('python-contracts', guard + ['test', '--base', selected['base'], '--language', 'python'], root, 'guard-python'))
        if policy['javascript_required']:
            steps.append(('architecture-javascript', guard + ['check', '--language', 'javascript'], root, None))
            if policy['source_changed']:
                steps += [('frontend-tests', ['npm', 'test'], root / 'workspace-app', 'node'),
                          ('frontend-build', ['npm', 'run', 'build'], root / 'workspace-app', None)]
            else:
                steps += [('frontend-architecture', ['node', '--test', 'workspace-app/src/architectureImports.test.js'], root, 'node'),
                          ('frontend-contracts', guard + ['test', '--base', selected['base'], '--language', 'javascript'], root, 'guard-node')]
        if policy['desktop_required']:
            steps.append(('desktop-contracts', guard + ['test', '--base', selected['base'], '--language', 'desktop'], root, 'guard-node'))
    if selected['integration']['pages']:
        steps.append(('release-pages', [py, '-B', '-m', 'unittest', 'discover', '-s', 'python/tests', '-p', 'test_desktop_release_pages.py', '-v'], root, 'python'))
    return steps


def pending_requirements(selected):
    """Describe unimplemented adapters honestly, without granting qualification."""
    requirements = ['independent-current-head-review']
    if not selected['architecture']['documentation_only']:
        requirements += ['core-correctness', 'matched-million-comparison',
                         'native-mysql-lifecycle-transfer', 'native-scientific-baseline']
    for name, required in selected['integration'].items():
        if required and name != 'pages':
            requirements.append('integration-' + name)
    return requirements


def plan_checks(root, selected, *, python=None):
    return [{'id': name, 'command': command, 'cwd': str(cwd), 'summary_kind': kind}
            for name, command, cwd, kind in command_steps(root, selected, python=python)]


def detailed_plan(root, base, head='HEAD', profile='pr'):
    selected = plan(root, base, head, profile)
    selected['checks'] = plan_checks(root, selected)
    selected['pending_requirements'] = pending_requirements(selected)
    return selected


def read_saved_plan(path, expected_sha256):
    if not re.fullmatch('[0-9a-f]{64}', expected_sha256):
        raise ValueError('Plan validation requires an independently supplied lowercase SHA-256')
    path = path.absolute()
    if os.path.normpath(path) != str(path):
        raise ValueError('Saved plan must be a canonical regular file, without symlinks')
    # Bind each ancestor before opening its child. A pathname precheck cannot
    # prevent a directory from being replaced by a symlink before a later open.
    descriptor = None
    try:
        descriptor = os.open(path.anchor, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        for component in path.parts[1:-1]:
            child = os.open(component, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=descriptor)
            os.close(descriptor)
            descriptor = child
        child = os.open(path.name, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW, dir_fd=descriptor)
        os.close(descriptor)
        descriptor = child
        if not stat.S_ISREG(os.fstat(descriptor).st_mode):
            raise ValueError('Saved plan must be a regular file')
        with os.fdopen(descriptor, 'rb') as stream:
            descriptor = None
            raw = stream.read(PLAN_BYTE_LIMIT + 1)
    except OSError as error:
        raise ValueError('Saved plan must be a canonical regular file, without symlinks') from error
    finally:
        if descriptor is not None:
            os.close(descriptor)
    if not 0 < len(raw) <= PLAN_BYTE_LIMIT:
        raise ValueError('Saved plan is empty or exceeds the 4 MiB limit')
    if hashlib.sha256(raw).hexdigest() != expected_sha256:
        raise ValueError('Saved plan SHA-256 differs')
    def unique(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError('Saved plan contains duplicate JSON fields')
            result[key] = value
        return result
    def nonfinite(_value):
        raise ValueError('Saved plan contains a nonfinite number')
    try:
        return json.loads(raw, object_pairs_hook=unique, parse_constant=nonfinite)
    except RecursionError as error:
        raise ValueError('Saved plan JSON nesting exceeds the parser limit') from error


def validate_plan(root, base, saved_path, expected_sha256, *, github_output=None):
    """Compare retained plan data with current owners; never execute its commands."""
    if not re.fullmatch('[0-9a-f]{40}', base) or base == '0' * 40:
        raise ValueError('Plan validation requires an explicit full ancestor SHA')
    fresh = detailed_plan(root, base, profile='pr')
    saved = read_saved_plan(saved_path, expected_sha256)
    try:
        saved_root = saved['harness']['root']
        saved_python = saved['checks'][0]['command'][0]
    except (KeyError, IndexError, TypeError) as error:
        raise ValueError('Saved plan lacks its harness and complete command descriptions') from error
    for value in (saved_root, saved_python):
        if (not isinstance(value, str) or '\0' in value or not Path(value).is_absolute()
                or str(Path(value)) != value or os.path.normpath(value) != value):
            raise ValueError('Plan relocation requires canonical absolute paths')
    if not re.fullmatch(r'python(?:[23](?:\.\d+){0,2})?', Path(saved_python).name):
        raise ValueError('Plan relocation requires a Python executable path')
    # Reconstruct descriptions through the existing owner at the recorded
    # location. These paths are strings only: never resolve/read/execute them.
    portable = {**fresh, 'harness': {**fresh['harness'], 'root': saved_root},
                'checks': plan_checks(Path(saved_root), fresh, python=saved_python)}
    # JSON comparison keeps bool/int and int/float substitutions distinct.
    if json.dumps(saved, sort_keys=True, allow_nan=False) != json.dumps(portable, sort_keys=True, allow_nan=False):
        raise ValueError('Saved PR plan differs from the current source, policy or required checks')
    if snapshot(root) != fresh['source'] or input_hashes(root) != fresh['input_sha256']:
        raise ValueError('Source or verification policy changed during plan validation')
    if github_output is not None:
        try:
            inside_source = github_output.resolve().is_relative_to(root)
        except RuntimeError as error:
            raise ValueError('GitHub output path cannot be resolved') from error
        if inside_source:
            raise ValueError('GitHub output must be outside the source checkout')
        flags = ('documentation_only', 'source_changed', 'javascript_required', 'python_required', 'desktop_required')
        outputs = {name: fresh['architecture'][name] for name in flags}
        outputs.update(fresh['integration'], base=fresh['base'], plan_sha256=expected_sha256, plan_validated=True)
        integration_scope.write_github_outputs(github_output, outputs)
    return {'format': FORMAT, 'version': 1, 'mode': 'validate-plan', 'status': 'passed',
            'profile': 'pr', 'source': fresh['source'], 'base': fresh['base'],
            'input_sha256': fresh['input_sha256'], 'plan_sha256': expected_sha256,
            'pending_requirements': fresh['pending_requirements'], 'checks_executed': False,
            'qualification': 'none', 'independent_review': 'not-performed',
            'limits': ['Plan identity only; no source checks, native work or performance execution.',
                       'The supplied digest and review authority must be established independently.']}


def exclusive_output(root, output):
    output = output.absolute()
    if output.exists() or output.is_symlink():
        raise ValueError('Output must be a new directory; existing evidence is never overwritten')
    if output.resolve().is_relative_to(root):
        raise ValueError('Output must be outside the source checkout')
    output.mkdir(parents=True, exist_ok=False)
    return output.resolve()


def test_summary(output, kind):
    """Require the selected runner's complete summary, not merely exit zero."""
    if kind.startswith('guard-'):
        try:
            value = json.loads(output)
            runs = value['runs']
            if value['status'] != 'passed' or len(runs) != 1 or runs[0]['exit_code'] != 0:
                raise ValueError('Guard did not complete exactly one successful test command')
            output = runs[0]['output']
        except (ValueError, KeyError, TypeError):
            return {'complete': False, 'error': 'Missing complete guard test result'}
        kind = kind.removeprefix('guard-')
    if kind == 'python':
        summaries = re.findall(r'^Ran (\d+) tests? in [^\n]+\n\n(OK|FAILED)(?: \(([^)]*)\))?\s*$',
                               output, re.MULTILINE)
        if not summaries:
            return {'complete': False, 'error': 'Missing unittest completion summary'}
        tests, status, details = summaries[-1]
        counts = {'tests': int(tests), 'failures': 0, 'errors': 0, 'skipped': 0,
                  'expected failures': 0, 'unexpected successes': 0}
        for item in details.split(', ') if details else []:
            match = re.fullmatch(r'([a-z ]+)=(\d+)', item)
            if not match or match[1] not in counts or match[1] == 'tests':
                return {'complete': False, 'error': 'Unknown unittest summary outcome'}
            counts[match[1]] = int(match[2])
        complete = status == 'OK' and counts['tests'] > 0 and not any(
            count for key, count in counts.items() if key != 'tests')
    elif kind == 'node':
        counts = {}
        for field in ('tests', 'suites', 'pass', 'fail', 'cancelled', 'skipped', 'todo'):
            matches = re.findall(r'^(?:#|ℹ) ' + field + r' (\d+)\s*$', output, re.MULTILINE)
            if len(matches) != 1:
                return {'complete': False, 'error': 'Missing or ambiguous Node test completion summary'}
            counts[field] = int(matches[0])
        duration = re.findall(r'^(?:#|ℹ) duration_ms \d+(?:\.\d+)?\s*$', output, re.MULTILINE)
        complete = (len(duration) == 1 and counts['tests'] > 0 and counts['pass'] == counts['tests']
                    and not any(counts[field] for field in ('fail', 'cancelled', 'skipped', 'todo')))
    else:
        raise ValueError('Unknown test summary kind')
    return {'complete': complete, 'counts': counts,
            **({} if complete else {'error': 'Tests are empty, incomplete or contain non-passing cases'})}


def group_alive(group):
    try:
        os.killpg(group, 0)
        return True
    except ProcessLookupError:
        return False


def stop_source_group(child):
    """Only the new group owned by a source command; never a native-app harness."""
    try:
        for sig in (signal.SIGTERM, signal.SIGKILL):
            if not group_alive(child.pid):
                child.wait(timeout=1)
                return not group_alive(child.pid)
            os.killpg(child.pid, sig)
            deadline = time.monotonic() + 1
            # A dying leader can make a signal-0 probe ambiguous on Darwin.
            # Reap within the same grace period, then prove the whole group gone.
            try:
                child.wait(timeout=max(0, deadline - time.monotonic()))
            except subprocess.TimeoutExpired:
                continue  # Escalate a surviving leader just like any other member.
            while group_alive(child.pid):
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    break
                time.sleep(min(.02, remaining))
            else:
                return True
        return child.poll() is not None and not group_alive(child.pid)
    except ProcessLookupError:
        # The group can disappear between its liveness check and killpg.
        # Reap the owned leader and recheck; other signaling errors stay unknown.
        try:
            child.wait(timeout=1)
            return not group_alive(child.pid)
        except (OSError, subprocess.TimeoutExpired):
            return False
    except (OSError, subprocess.TimeoutExpired):
        return False


def execute(name, command, cwd, output, *, timeout=600, test_kind=None):
    log = output / (name + '.log')
    started = time.monotonic()
    result = {'id': name, 'command': command, 'cwd': str(cwd), 'status': 'failed',
              'exit_code': None, 'log': log.name}
    preferences = output / 'state' / name / 'preferences'
    preferences.mkdir(parents=True, exist_ok=False)
    result['preferences_directory'] = str(preferences)
    env = {**os.environ, 'PYTHONDONTWRITEBYTECODE': '1', 'RIEKE_PREFERENCES_DIR': str(preferences),
           'PYTHONPATH': os.pathsep.join((str(cwd / 'python'), str(cwd / 'python/tests')))}
    with log.open('x') as stream:
        child = None
        try:
            require_git_environment()
            if 'NODE_OPTIONS' in env or 'RIEKE_TEST_DOM_MODULE' in env:
                raise ValueError('NODE_OPTIONS and RIEKE_TEST_DOM_MODULE must be unset for verification')
            child = subprocess.Popen(command, cwd=cwd, env=env, stdout=stream,
                                     stderr=subprocess.STDOUT, start_new_session=True)
            result['exit_code'] = child.wait(timeout=timeout)
            result['status'] = 'passed' if result['exit_code'] == 0 else 'failed'
            if group_alive(child.pid):
                result.update(status='failed', error='Command exited with live members in its owned process group')
                closed = stop_source_group(child)
            else:
                closed = True
            result['cleanup'] = 'process-group-exited' if closed else 'unconfirmed'
        except subprocess.TimeoutExpired:
            closed = child is not None and stop_source_group(child)
            result.update(error=f'Command exceeded {timeout} seconds',
                          cleanup='process-group-exited' if closed else 'unconfirmed')
        except OSError as error:
            result.update(status='blocked', error=str(error))
            result['cleanup'] = 'not-started' if child is None else (
                'process-group-exited' if stop_source_group(child) else 'unconfirmed')
        except BaseException:
            if child is not None:
                stop_source_group(child)
            raise
    if test_kind:
        result['test_summary'] = test_summary(log.read_text(errors='replace'), test_kind)
        if result['status'] == 'passed' and not result['test_summary']['complete']:
            result.update(status='blocked', error=result['test_summary']['error'])
    if result.get('cleanup') != 'unconfirmed':
        result['log_sha256'] = sha(log)
    else:
        result.update(status='failed', log_unsealed=True)
    result['elapsed_seconds'] = time.monotonic() - started
    return result


def write(path, value):
    with path.open('x') as stream:
        json.dump(value, stream, indent=2, allow_nan=False)
        stream.write('\n')


def run(root, base, head, profile, output):
    selected = plan(root, base, head, profile)
    output = exclusive_output(root, output)
    write(output / 'plan.json', selected)
    results = []
    execution_error = None
    current = None
    try:
        for name, command, cwd, test_kind in command_steps(root, selected):
            current = name
            if any(row['status'] == 'failed' for row in results):
                results.append({'id': name, 'status': 'not-run', 'reason': 'Earlier source check failed'})
                continue
            results.append(execute(name, command, cwd, output, test_kind=test_kind))
    except BaseException as error:
        execution_error = f'{type(error).__name__}: {error}'
        results.append({'id': current or 'planning', 'status': 'failed',
                        'error': execution_error, 'cleanup': 'unconfirmed'})
        raise
    finally:
        try:
            after = snapshot(root)
            unchanged = after == selected['source'] and input_hashes(root) == selected['input_sha256']
        except (ValueError, OSError):
            after = {'error': 'Source identity could not be rechecked'}
            unchanged = False
        pending = pending_requirements(selected) if profile == 'pr' else []
        failed = bool(execution_error) or not unchanged or any(row['status'] == 'failed' for row in results)
        blocked = pending or any(row['status'] != 'passed' for row in results)
        result = {'format': FORMAT, 'version': 1, 'mode': 'run',
                  'status': 'failed' if failed else 'blocked' if blocked else 'passed',
                  'qualification': 'source-only' if profile == 'source' and not failed and not blocked else 'none',
                  'profile': profile, 'source': selected['source'], 'source_after': after,
                  'source_unchanged': unchanged, 'base': selected['base'],
                  'input_sha256': selected['input_sha256'], 'harness': selected['harness'],
                  'plan_sha256': sha(output / 'plan.json'), 'runtime': runtime(), 'checks': results,
                  'environment_policy': ENVIRONMENT_POLICY,
                  'pending_requirements': [{'id': name, 'status': 'blocked',
                      'reason': 'This adapter does not execute or independently validate this requirement'} for name in pending],
                  'independent_review': 'not-performed'}
        write(output / 'receipt.json', result)
    return result


def compare(root, kind, baseline, candidate, output):
    safe_interpreter()
    if root != ROOT:
        raise ValueError("Run the target checkout's tools/verify.py; --root must match its source root")
    before = snapshot(root)
    if before['dirty']:
        raise ValueError('Comparison harness checkout must be clean')
    for path in (baseline, candidate):
        if not path.is_file() or path.is_symlink():
            raise ValueError('Comparison requires existing regular receipt files')
    inputs = {'baseline': sha(baseline), 'candidate': sha(candidate)}
    suffix = 'md' if kind == 'core' else 'json'
    comparator = root / COMPARATORS[kind]
    comparator_sha = sha(comparator)
    output = exclusive_output(root, output)
    command = [sys.executable, '-B', str(comparator), 'compare', str(baseline.resolve()),
               str(candidate.resolve()), '--output', str(output / ('comparison.' + suffix))]
    result = {'id': 'compare-' + kind, 'command': command, 'cwd': str(root),
              'status': 'failed', 'exit_code': None}
    try:
        result = execute('compare-' + kind, command, root, output)
        if inputs != {'baseline': sha(baseline), 'candidate': sha(candidate)}:
            result.update(status='failed', error='Comparison inputs changed during execution')
        if snapshot(root) != before or sha(comparator) != comparator_sha:
            result.update(status='failed', error='Comparison harness changed during execution')
    except BaseException as error:
        result.update(status='failed', error=f'{type(error).__name__}: {error}', cleanup='unconfirmed')
        raise
    finally:
        artifacts, unsealed = {}, []
        for path in output.iterdir():
            try:
                if path.is_file() and not path.is_symlink():
                    if result.get('cleanup') == 'unconfirmed':
                        unsealed.append(path.name)
                    else:
                        artifacts[path.name] = sha(path)
            except OSError:
                result.update(status='failed', error='Could not hash a partial comparison artifact')
        if result['status'] == 'passed' and 'comparison.json' not in artifacts:
            result.update(status='failed', error='Comparator did not produce its required result')
        receipt = {'format': FORMAT, 'version': 1, 'mode': 'compare', 'kind': kind,
                   'status': result['status'], 'source': before, 'input_sha256': inputs,
                   'comparator_sha256': comparator_sha, 'artifacts': artifacts,
                   'unsealed_artifacts': unsealed, 'check': result,
                   'qualification': 'existing-comparator-only' if result['status'] == 'passed' else 'none',
                   'environment_policy': ENVIRONMENT_POLICY, 'independent_review': 'not-performed'}
        write(output / 'receipt.json', receipt)
    return receipt


def scientific(root, profile, expected, output):
    """Validate retained coverage only; the native runner is never executed here."""
    safe_interpreter()
    if root != ROOT:
        raise ValueError("Run the target checkout's tools/verify.py; --root must match its source root")
    before = snapshot(root)
    if before['dirty']:
        raise ValueError('Scientific coverage validator checkout must be clean')
    version = coverage.PROFILES.get(profile, 1)
    suffix = '' if version == 1 else f'-v{version}'
    manifest = root / f'desktop/scientific-scenarios{suffix}.json'
    validator = root / 'tools/desktop_source_ci.py'
    validators = [validator] if version == 1 else [
        root / f'tools/scientific_scenario_{name}.py' for name in coverage.MODULES]
    policy_hashes = {str(path.relative_to(root)): sha(path) for path in (*validators, Path(__file__), manifest)}
    output = exclusive_output(root, output)
    try:
        if Path(os.path.abspath(expected)).is_relative_to(root):
            raise ValueError('Scientific expectation must be outside the validator checkout')
        if version == 1:
            result = desktop_source_ci.read_scientific_coverage(manifest, expected,
                validator_sha256=policy_hashes['tools/desktop_source_ci.py'], profile=profile)
        else:
            digest = coverage.digest({path.name: policy_hashes[str(path.relative_to(root))]
                                      for path in (*validators, Path(__file__))})
            result = coverage.validate(manifest, expected, validator_sha256=digest, profile=profile)
    except (ValueError, OSError, KeyError, TypeError, AttributeError, IndexError, OverflowError, RecursionError) as error:
        result = {'format': 'disco-scientific-coverage', 'version': version, 'profile': profile,
                  'status': 'failed', 'error': str(error), 'qualification': 'none',
                  'independent_review': 'not-performed'}
    after = snapshot(root)
    unchanged = before == after and all(sha(root / name) == digest for name, digest in policy_hashes.items())
    if not unchanged:
        result.update(status='failed', error='Scientific coverage validator source changed')
    result.update(source=before, source_after=after, source_unchanged=unchanged,
                  policy_sha256=policy_hashes, mode='scientific', native_execution=False)
    write(output / 'receipt.json', result)
    return result


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, default=ROOT)
    sub = parser.add_subparsers(dest='mode', required=True)
    sub.add_parser('doctor')
    for name in ('plan', 'run'):
        item = sub.add_parser(name)
        item.add_argument('--base', required=True)
        item.add_argument('--head', default='HEAD')
        item.add_argument('--profile', choices=PROFILES, default='pr')
        if name == 'run':
            item.add_argument('--output', type=Path, required=True)
    item = sub.add_parser('compare')
    item.add_argument('--kind', choices=tuple(COMPARATORS), required=True)
    item.add_argument('--baseline', type=Path, required=True)
    item.add_argument('--candidate', type=Path, required=True)
    item.add_argument('--output', type=Path, required=True)
    item = sub.add_parser('scientific', help='Read-only coverage validation; does not qualify a PR or release')
    item.add_argument('--profile', choices=desktop_source_ci.SCIENTIFIC_PROFILES + tuple(coverage.PROFILES), required=True)
    item.add_argument('--expected', type=Path, required=True, help='Externally reviewed identity and artifact bindings')
    item.add_argument('--output', type=Path, required=True)
    item = sub.add_parser('validate-plan', help='Read-only validation of a saved PR plan against this checkout')
    item.add_argument('--base', required=True, help='Independently selected full ancestor SHA')
    item.add_argument('--plan', type=Path, required=True)
    item.add_argument('--sha256', required=True, help='Independently supplied SHA-256 of the saved plan bytes')
    item.add_argument('--github-output', type=Path, help='Append only successfully validated selection fields outside the checkout')
    args = parser.parse_args(argv)
    try:
        root = args.root.resolve(strict=True)
        if args.mode == 'doctor':
            result = doctor(root)
        elif args.mode == 'plan':
            result = detailed_plan(root, args.base, args.head, args.profile)
        elif args.mode == 'validate-plan':
            result = validate_plan(root, args.base, args.plan, args.sha256, github_output=args.github_output)
        elif args.mode == 'run':
            result = run(root, args.base, args.head, args.profile, args.output)
        elif args.mode == 'scientific':
            result = scientific(root, args.profile, args.expected, args.output)
        else:
            result = compare(root, args.kind, args.baseline, args.candidate, args.output)
        print(json.dumps(result, indent=2, allow_nan=False))
        # Preserve comparator review-trigger exit 2; never downgrade it to green.
        if args.mode == 'compare' and result['check']['exit_code']:
            return result['check']['exit_code'] if result['check']['exit_code'] > 0 else 1
        return 1 if result['status'] == 'failed' else 2 if result['status'] == 'blocked' else 0
    except (ValueError, OSError, KeyError, TypeError, SyntaxError) as error:
        print(json.dumps({'format': FORMAT, 'version': 1, 'status': 'failed', 'error': str(error)}))
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
