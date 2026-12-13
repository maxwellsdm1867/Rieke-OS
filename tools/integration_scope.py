"""Select the user workflows a change can affect for Disco integration."""
import argparse
import json
import os
from pathlib import Path, PurePosixPath
import re
import subprocess


NATIVE = (
    '.github/workflows/desktop-startup-quit.yml', 'tools/desktop_packaging_fs.cjs',
    'desktop/entry.cjs', 'desktop/bootstrap.cjs', 'desktop/main.cjs', 'desktop/supervisor.cjs',
    'desktop/preload.cjs', 'desktop/project-views.cjs', 'desktop/session-profiles.cjs',
    'desktop/runtime-generations.cjs', 'desktop/runtime-store.py', 'desktop/close/*.cjs',
    'desktop/startup/*.cjs', 'desktop/integrity/*.cjs', 'desktop/e2e/startup-quit*',
    'desktop/e2e/helpers.cjs', 'desktop/e2e/packaged-path.cjs', 'tools/organization_e2e_fixture.py',
    'desktop/distribution.json', 'desktop/package.json', 'desktop/package-lock.json',
    'desktop/tests/main-startup-restoration.test.cjs', 'desktop/drafts/*.cjs',
    'python/workspace_desktop.py', 'tools/desktop_build_runtime.py', 'tools/desktop_runtime_manifest.py',
    'desktop/python-runtime.json', 'desktop/seal-testing.cjs', 'desktop/sign-runtime.cjs',
    'desktop/distribution.cjs', 'desktop/entitlements.mac.plist', 'python/workspace-mysql-runtime.json',
    'python/workspace-runtime.lock', 'python/workspace-source.json',
)
INSTALL = (
    'install.sh', 'install.ps1', 'rieke.py', 'python/workspace_bootstrap.py',
    'python/workspace_mysql_runtime.py', 'python/workspace-mysql-runtime.json',
    'python/workspace-runtime.lock', 'requirements.txt', '.github/workflows/verify.yml',
)
PAGES = (
    'README.md', 'CHANGELOG.md', '.github/workflows/release-pages.yml',
    'tools/desktop_release_pages.py', 'python/tests/test_desktop_release_pages.py',
)
POLICY = ('.github/workflows/integration.yml', 'tools/integration_scope.py', 'tools/integration_reuse.py')


def select(paths):
    return {name: paths is None or any(PurePosixPath('/' + path).match('/' + pattern) for path in paths
                                        for pattern in (*patterns, *POLICY))
            for name, patterns in [('native', NATIVE), ('install', INSTALL), ('pages', PAGES)]}


def changed_paths(base):
    if not re.fullmatch(r'[0-9a-f]{40}', base) or base == '0' * 40:
        return None
    if subprocess.run(['git', 'merge-base', '--is-ancestor', base, 'HEAD']).returncode:
        return None
    data = subprocess.check_output(['git', 'diff', '--name-only', '--no-renames', '-z', base, 'HEAD'])
    return [path.decode('utf-8', 'surrogateescape') for path in data.split(b'\0') if path]


def verify_release_pages(base, ref, sha, parents, paths):
    if (not re.fullmatch(r'[0-9a-f]{40}', sha) or ref != 'refs/heads/disco-release-pages-ci/' + sha
            or parents != [base] or not paths or not set(paths) <= {'README.md', 'CHANGELOG.md'}):
        raise ValueError('Manual integration requires a staged documentation-only commit with the expected parent')


def authorize_plan_context(env, event, consumer, base, plan_sha256='', plan_run_id='', plan_run_attempt=''):
    """Bind a shared plan to its caller/event; no network or verification work."""
    if __package__:
        from tools.integration_reuse import checkout, workflow_name
    else:
        from integration_reuse import checkout, workflow_name
    caller = workflow_name(env)
    if consumer not in ('integration.yml', 'workspace-ci.yml', 'everyday-million.yml'):
        raise ValueError('Unknown plan consumer')
    if event['repository']['full_name'] != env['GITHUB_REPOSITORY']:
        raise ValueError('Event repository differs from the workflow')
    tree, parents = checkout(env)
    kind = env['GITHUB_EVENT_NAME']
    if caller == consumer and consumer != 'integration.yml':
        allowed = ('workflow_dispatch', 'push') if consumer == 'workspace-ci.yml' else ('workflow_dispatch',)
        if kind not in allowed or any((plan_sha256, plan_run_id, plan_run_attempt)):
            raise ValueError('Unexpected standalone workflow event or shared-plan bindings')
        return {'plan_required': False, 'head': env['GITHUB_SHA'], 'tree': tree}
    if caller != 'integration.yml':
        raise ValueError('Shared plans require the integration.yml caller; missing inputs cannot select standalone mode')
    if not re.fullmatch('[0-9a-f]{40}', base) or base == '0' * 40:
        raise ValueError('Fresh integration requires an explicit full ancestor SHA; no unbound all-check fallback')
    paths = changed_paths(base)
    if paths is None:
        raise ValueError('Fresh integration base is unavailable or not an ancestor')
    if kind == 'pull_request':
        pr = event['pull_request']
        number = pr['number']
        if (type(number) is not int or number <= 0 or env['GITHUB_REF'] != f'refs/pull/{number}/merge'
                or base != pr['base']['sha'] or parents != [base, pr['head']['sha']]):
            raise ValueError('Tested merge commit differs from the PR base/head event identities')
    elif kind == 'push':
        if (base != event['before'] or env['GITHUB_SHA'] != event['after']
                or env['GITHUB_REF'] != event['ref']):
            raise ValueError('Push source or base differs from the event')
    elif kind == 'workflow_dispatch':
        if base != event['inputs']['base_sha']:
            raise ValueError('Manual integration base differs from the dispatch input')
        verify_release_pages(base, env['GITHUB_REF'], env['GITHUB_SHA'], parents, paths)
    else:
        raise ValueError('Unsupported integration event')
    run_id, attempt = env['GITHUB_RUN_ID'], env['GITHUB_RUN_ATTEMPT']
    if not all(re.fullmatch('[1-9][0-9]{0,19}', value) for value in (run_id, attempt)):
        raise ValueError('Invalid current workflow run identity')
    result = {'plan_required': True, 'base': base, 'head': env['GITHUB_SHA'], 'tree': tree,
              'plan_run_id': run_id, 'plan_run_attempt': attempt,
              'plan_artifact': f'disco-verification-plan-{run_id}-{attempt}'}
    if consumer == 'integration.yml':
        if any((plan_sha256, plan_run_id, plan_run_attempt)):
            raise ValueError('Integration scope must produce its own plan')
    else:
        if (not re.fullmatch('[0-9a-f]{64}', plan_sha256)
                or not all(re.fullmatch('[1-9][0-9]{0,19}', value) for value in (plan_run_id, plan_run_attempt))):
            raise ValueError('Integration caller requires complete nonempty shared-plan bindings')
        if plan_run_id != run_id:
            raise ValueError('Shared plan belongs to another workflow run')
        if int(plan_run_attempt) < int(attempt):
            raise ValueError('Verification plan belongs to an earlier attempt; rerun all jobs to regenerate the shared plan')
        if plan_run_attempt != attempt:
            raise ValueError('Shared plan cannot originate from a future workflow attempt')
        result['plan_sha256'] = plan_sha256
    return result


def write_github_outputs(path, values):
    rows = []
    for name, value in values.items():
        if not re.fullmatch('[a-z][a-z0-9_]*', name) or not isinstance(value, (str, bool)):
            raise ValueError('Invalid GitHub output field')
        text = str(value).lower() if isinstance(value, bool) else value
        if '\n' in text or '\r' in text:
            raise ValueError('GitHub outputs cannot contain line breaks')
        rows.append(f'{name}={text}\n')
    with path.open('a') as out:
        out.write(''.join(rows))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--base', required=True)
    parser.add_argument('--github-output', required=True, type=Path)
    parser.add_argument('--consumer', choices=('integration.yml', 'workspace-ci.yml', 'everyday-million.yml'))
    parser.add_argument('--plan-sha256', default='')
    parser.add_argument('--plan-run-id', default='')
    parser.add_argument('--plan-run-attempt', default='')
    args = parser.parse_args()
    try:
        if args.consumer:
            event = json.loads(Path(os.environ['GITHUB_EVENT_PATH']).read_text())
            result = authorize_plan_context(os.environ, event, args.consumer, args.base,
                                            args.plan_sha256, args.plan_run_id, args.plan_run_attempt)
        else:
            paths = changed_paths(args.base)
            if os.environ.get('GITHUB_EVENT_NAME') == 'workflow_dispatch':
                commit, *parents = subprocess.check_output(['git', 'rev-list', '--parents', '-n1', 'HEAD'], text=True).split()
                if commit != os.environ['GITHUB_SHA']:
                    raise ValueError('Checkout differs from the dispatch revision')
                verify_release_pages(args.base, os.environ['GITHUB_REF'], commit, parents, paths)
            result = select(paths)
        write_github_outputs(args.github_output, result)
        print(json.dumps(result))
        return 0
    except (ValueError, OSError, KeyError, TypeError, subprocess.SubprocessError) as error:
        print(json.dumps({'status': 'failed', 'error': str(error)}))
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
