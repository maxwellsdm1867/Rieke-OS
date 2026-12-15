"""One-shot supplemental production browser trace diagnostic on isolated H5 copies."""
import argparse
import json
import logging
import os
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile
import threading
import time

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path[:0] = [str(HERE), str(ROOT), str(ROOT / 'tools'), str(ROOT / 'python')]

from fixture_data import build, fingerprint, require, select


def instrument(app, result):
    """Observe real calls without substituting replies or loading the helper early."""
    import workspace_trace_native as native
    counters = result['native_reads'] = {}
    for name in ('read_native_values', 'reduce_native_display'):
        counts = counters[name] = {'accepted': 0, 'fallback': 0}
        original = getattr(native, name)

        def observe(*args, fn=original, bucket=counts, **kwargs):
            value = fn(*args, **kwargs)
            bucket['fallback' if value is None else 'accepted'] += 1
            return value

        setattr(native, name, observe)
    require(app.extensions['trace_views']._canonical(), 'unsealed trace view')
    require(app.extensions['protocol_state_reader']._native_contract(), 'protocol policy')


def serve(work, app, meta, output, result):
    from flask import abort, g, request, send_from_directory
    from werkzeug.serving import make_server

    secret = secrets.token_hex(32)
    app._got_first_request = False  # owned composition has already performed its fixture import
    app.config['TESTING'] = False
    app.config['PROPAGATE_EXCEPTIONS'] = False
    app.logger.disabled = True
    logging.getLogger('werkzeug').disabled = True
    errors = result['http_errors'] = []

    def authenticate():
        g.start = time.perf_counter()
        if request.headers.get('X-Local-Probe') != secret:
            abort(403)
    app.before_request_funcs.setdefault(None, []).insert(0, authenticate)

    @app.after_request
    def check_response(response):
        response.headers['Content-Security-Policy'] = (
            "default-src 'self'; connect-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
            "img-src 'self' data:; font-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
        response.headers['Cache-Control'] = 'no-store'
        response.headers['Server-Timing'] = 'request;dur=%.3f' % ((time.perf_counter() - g.start) * 1000)
        if response.status_code >= 400:
            errors.append(response.status_code)
        return response

    @app.get('/__workflow__')
    def shell():
        return send_from_directory(work / 'production-dist', 'index.html')

    @app.get('/__workflow-assets/<path:name>')
    def asset(name):
        return send_from_directory(work / 'production-dist', name)

    with make_server('127.0.0.1', 0, app, threaded=True) as server:
        meta['port'] = server.server_port
        (work / 'meta.json').write_text(json.dumps(meta))
        thread = threading.Thread(target=server.serve_forever)
        thread.start()
        try:
            cmd = ['node', str(HERE / 'browser.mjs'), str(work), str(output)]
            if result['electron']:
                cmd.append('--electron')
            env = {k: os.environ[k] for k in ('PATH', 'TMPDIR', 'LANG', 'HOME', 'PLAYWRIGHT_BROWSERS_PATH')
                   if k in os.environ}
            if result['electron']:
                env['HOME'] = str(work)
            proc = subprocess.run(cmd, env=dict(env, LOCAL_PROBE=secret), cwd=ROOT)
            result['node_exit'] = proc.returncode
        finally:
            server.shutdown()
            thread.join()
    result['server_closed'] = True
    data = json.loads((output / 'browser.json').read_bytes())
    require(data['electron'] is result['electron'], 'renderer mode')
    result['browser_closed'] = data['browser_closed']
    require(not errors and data['browser_closed'] and not proc.returncode and
            data['status'] == 'passed', 'browser checks')


def execute(args, work, result):
    # Keep fixture, browser profile, build output and raw oracles under one private root.
    from desktop_build_trace_native import build_trace_native
    os.environ.update(RIEKE_DESKTOP_RUNTIME=str(work), RIEKE_PREFERENCES_DIR=str(work / 'preferences'),
                      TMPDIR=str(work), MPLCONFIGDIR=str(work / 'mpl'))
    tempfile.tempdir = str(work)
    os.environ.pop('PREPARED_GEOMETRY_BROWSER', None)
    result['stage'] = 'read-only selection'
    recordings = select(args.h5, args.samples)
    result['payload_sha256'] = [r[2] for r in recordings]
    for i, (data, _, _) in enumerate(recordings):
        (work / f'{i}.bin').write_bytes(data['quantity'].tobytes())
    result['stage'] = 'native build'
    result['native'] = build_trace_native(work / 'native')
    result['stage'] = 'sealed fixture'
    fixture, app, meta = build(ROOT, work, args.epochs, recordings)
    try:
        result['source_sha256'] = meta['sources']
        instrument(app, result)
        # Match the dedicated project process in workspace_desktop and the
        # fixed workflow benchmark. No sample read or response is primed.
        from workspace_process_heap import install
        heap = install(app)
        result['project_heap'] = 'dedicated-project-v1'
        try:
            from workspace_trace_chunk_iteration import prepare_project_trace_reader
            result['native_chunk_binding'] = prepare_project_trace_reader()
            result['stage'] = 'browser'
            serve(work, app, meta, args.output, result)
        finally:
            heap.close()
            result['heap_closed'] = True
        require(all(c['accepted'] and not c['fallback'] for c in result['native_reads'].values()),
                'native admission')
        require(app.extensions['trace_views']._canonical(), 'lost trace authority')
    finally:
        result['fixture_closed'] = fixture.doCleanups() is True
        require(result['fixture_closed'], 'fixture closure')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--h5', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--samples', type=int, choices=(300000, 600000), required=True)
    parser.add_argument('--electron', action='store_true', help='use an isolated development Electron window')
    parser.add_argument('--epochs', type=int, default=20000)
    args = parser.parse_args()
    require(sys.flags.isolated and sys.dont_write_bytecode and __debug__, 'use source Python -I -B')
    require(args.h5.is_absolute() and args.h5.resolve(strict=True) == args.h5 and
            args.h5.is_file() and args.h5.suffix.lower() == '.h5', 'explicit canonical H5 required')
    require(args.output.is_absolute() and args.output.parent.resolve(strict=True) == args.output.parent
            and not args.output.is_relative_to(ROOT), 'external absolute output required')
    require(1000 <= args.epochs <= 1000000 and args.epochs % 100 == 0, 'invalid epoch count')
    before = fingerprint(args.h5)
    args.output.mkdir(mode=0o700)
    result = dict(status='failed', electron=args.electron, stage='setup', samples=args.samples, epochs=args.epochs,
                  clock='DOM click to canvas stroke, strict <50 ms', native_mysql=False,
                  installed_app=False, release_qualification=False, os_cache='uncontrolled')
    started = time.monotonic()
    try:
        result['head'] = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip()
        result['dirty'] = bool(subprocess.check_output(['git', 'status', '--porcelain'], cwd=ROOT))
        with tempfile.TemporaryDirectory(prefix='disco-epoch-click-') as temp:
            execute(args, Path(temp).resolve(), result)
        result.update(status='passed', stage='complete')
    except Exception as exc:
        result['error_type'] = type(exc).__name__
    finally:
        result['temporary_removed'] = 'temp' in locals() and not os.path.lexists(temp)
        try:
            result['source_unchanged'] = before == fingerprint(args.h5)
        except OSError:
            result['source_unchanged'] = False
        if not (result['temporary_removed'] and result['source_unchanged']):
            result['status'] = 'failed'
        result['elapsed_seconds'] = time.monotonic() - started
        with (args.output / 'receipt.json').open('x') as f:
            json.dump(result, f, indent=2)
        print(result['status'], result['stage'], args.output)
    return 0 if result['status'] == 'passed' else 1


if __name__ == '__main__':
    sys.exit(main())
