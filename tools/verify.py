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
import subprocess
import sys
import time

import architecture_guard as architecture
import desktop_release_plan
import integration_scope


ROOT = Path(__file__).resolve().parents[1]
FORMAT = 'disco-verification'
PROFILES = ('diagnostic', 'source', 'pr')
INPUTS = (
    'tools/verify.py', 'tools/architecture_guard.py', 'tools/architecture_module_policy.py',
    'tools/integration_scope.py', 'tools/desktop_release_plan.py',
    'docs/architecture/adopted-port-checks.json', 'benchmarks/registry.json',
    '.github/workflows/workspace-ci.yml', '.github/workflows/integration.yml',
    '.github/workflows/everyday-million.yml', 'python/workspace-runtime.lock',
    'desktop/requirements.lock', 'desktop/scientific-wheels.lock',
    'workspace-app/package-lock.json', 'desktop/package-lock.json',
    'desktop/application-profile.json', 'rieke-release.json',
)
COMPARATORS = {'core': 'tools/benchmark.py', 'everyday': 'tools/benchmark_everyday.py',
               'workflow': 'tools/benchmark_workflow.py'}


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def git(root, *args):
    result = subprocess.run(['git', '-C', str(root), *args], text=True,
                            capture_output=True, check=False)
    if result.returncode:
        raise ValueError(result.stderr.strip() or 'Git inspection failed')
    return result.stdout.strip()


def snapshot(root):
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
    missing += [name for name, version in env['packages'].items() if version is None]
    if 'RIEKE_TEST_DOM_MODULE' in os.environ:
        missing.append('RIEKE_TEST_DOM_MODULE must be unset')
    return {'format': FORMAT, 'version': 1, 'mode': 'doctor',
            'status': 'blocked' if missing else 'ready', 'source': snapshot(root),
            'runtime': env, 'missing_prerequisites': missing,
            'qualification': 'none',
            'limits': ['Readiness does not validate scientific dependencies or qualify an application.',
                       'No dependency installation, app launch or project access was performed.']}


def plan(root, base, head='HEAD', profile='pr'):
    safe_interpreter()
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
            'qualification': 'none', 'independent_review': 'not-performed'}


def command_steps(root, selected):
    """Mirror the existing source workflow; do not replace its policy owners."""
    py = sys.executable
    guard = [py, '-B', str(root / 'tools/architecture_guard.py')]
    steps = [('architecture-metadata', guard + ['check', '--language', 'metadata'], root)]
    if selected['profile'] == 'diagnostic':
        return steps
    policy = selected['architecture']
    if not policy['documentation_only']:
        if policy['python_required']:
            steps.append(('architecture-python', guard + ['check', '--language', 'python'], root))
            if policy['source_changed']:
                steps += [
                    ('release-validation', [py, '-B', 'tools/build_release.py', '--validate-only'], root),
                    ('application-profile', [py, '-B', 'tools/desktop_application_profile.py'], root),
                    ('python-central', [py, '-B', '-m', 'unittest', 'discover', '-s', 'python/tests', '-p', 'test_*.py', '-v'], root),
                    ('python-owners', [py, '-B', '-m', 'unittest', 'discover', '-s', 'python/disco', '-t', 'python', '-p', 'test_*.py', '-v'], root),
                ]
            else:
                steps.append(('python-contracts', guard + ['test', '--base', selected['base'], '--language', 'python'], root))
        if policy['javascript_required']:
            steps.append(('architecture-javascript', guard + ['check', '--language', 'javascript'], root))
            if policy['source_changed']:
                steps += [('frontend-tests', ['npm', 'test'], root / 'workspace-app'),
                          ('frontend-build', ['npm', 'run', 'build'], root / 'workspace-app')]
            else:
                steps += [('frontend-architecture', ['node', '--test', 'workspace-app/src/architectureImports.test.js'], root),
                          ('frontend-contracts', guard + ['test', '--base', selected['base'], '--language', 'javascript'], root)]
        if policy['desktop_required']:
            steps.append(('desktop-contracts', guard + ['test', '--base', selected['base'], '--language', 'desktop'], root))
    if selected['integration']['pages']:
        steps.append(('release-pages', [py, '-B', '-m', 'unittest', 'discover', '-s', 'python/tests', '-p', 'test_desktop_release_pages.py', '-v'], root))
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


def exclusive_output(root, output):
    output = output.absolute()
    if output.exists() or output.is_symlink():
        raise ValueError('Output must be a new directory; existing evidence is never overwritten')
    if output.resolve().is_relative_to(root):
        raise ValueError('Output must be outside the source checkout')
    output.mkdir(parents=True, exist_ok=False)
    return output.resolve()


def test_summary(output):
    # Guard commands embed their runner output in JSON. Inspect that output too.
    try:
        value = json.loads(output)
        if isinstance(value, dict) and isinstance(value.get('runs'), list):
            output += '\n' + '\n'.join(str(row.get('output', '')) for row in value['runs'])
    except ValueError:
        pass
    skips = [int(value) for value in re.findall(r'(?:skipped[= ]+)(\d+)', output)]
    return {'skipped': max(skips, default=0),
            'zero_tests': bool(re.search(r'Ran 0 tests?\b|(?:#|ℹ) tests 0\b', output))}


def execute(name, command, cwd, output, *, timeout=600):
    log = output / (name + '.log')
    started = time.monotonic()
    result = {'id': name, 'command': command, 'cwd': str(cwd), 'status': 'failed',
              'exit_code': None, 'log': log.name}
    env = {**os.environ, 'PYTHONDONTWRITEBYTECODE': '1',
           'PYTHONPATH': os.pathsep.join((str(cwd / 'python'), str(cwd / 'python/tests')))}
    with log.open('x') as stream:
        try:
            run = subprocess.run(command, cwd=cwd, env=env, stdout=stream,
                                 stderr=subprocess.STDOUT, timeout=timeout, check=False)
            result['exit_code'] = run.returncode
            result['status'] = 'passed' if run.returncode == 0 else 'failed'
        except subprocess.TimeoutExpired:
            result.update(error=f'Command exceeded {timeout} seconds', cleanup='unconfirmed')
        except OSError as error:
            result.update(status='blocked', error=str(error))
    result.update(test_summary(log.read_text(errors='replace')))
    if result['status'] == 'passed' and (result['skipped'] or result['zero_tests']):
        result.update(status='blocked', error='Skipped cases or zero collected tests require explicit review')
    result.update(log_sha256=sha(log), elapsed_seconds=time.monotonic() - started)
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
        for name, command, cwd in command_steps(root, selected):
            current = name
            if results and results[-1]['status'] != 'passed':
                results.append({'id': name, 'status': 'not-run', 'reason': 'Earlier source check did not pass'})
                continue
            results.append(execute(name, command, cwd, output))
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
    output = exclusive_output(root, output)
    inputs = {'baseline': sha(baseline), 'candidate': sha(candidate)}
    suffix = 'md' if kind == 'core' else 'json'
    comparator = root / COMPARATORS[kind]
    comparator_sha = sha(comparator)
    command = [sys.executable, '-B', str(comparator), 'compare', str(baseline.resolve()),
               str(candidate.resolve()), '--output', str(output / ('comparison.' + suffix))]
    result = execute('compare-' + kind, command, root, output)
    if inputs != {'baseline': sha(baseline), 'candidate': sha(candidate)}:
        result.update(status='failed', error='Comparison inputs changed during execution')
    if snapshot(root) != before or sha(comparator) != comparator_sha:
        result.update(status='failed', error='Comparison harness changed during execution')
    artifacts = {path.name: sha(path) for path in output.iterdir() if path.is_file()}
    if result['status'] == 'passed' and 'comparison.json' not in artifacts:
        result.update(status='failed', error='Comparator did not produce its required result')
    receipt = {'format': FORMAT, 'version': 1, 'mode': 'compare', 'kind': kind,
               'status': result['status'], 'source': before, 'input_sha256': inputs,
               'comparator_sha256': comparator_sha, 'artifacts': artifacts, 'check': result,
               'qualification': 'existing-comparator-only', 'independent_review': 'not-performed'}
    write(output / 'receipt.json', receipt)
    return receipt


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
    args = parser.parse_args(argv)
    try:
        root = args.root.resolve(strict=True)
        if args.mode == 'doctor':
            result = doctor(root)
        elif args.mode == 'plan':
            result = plan(root, args.base, args.head, args.profile)
            result['checks'] = [{'id': name, 'command': command, 'cwd': str(cwd)}
                                for name, command, cwd in command_steps(root, result)]
            result['pending_requirements'] = pending_requirements(result)
        elif args.mode == 'run':
            result = run(root, args.base, args.head, args.profile, args.output)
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
